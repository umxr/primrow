# Host a real store on AWS

Terraform makes one Lightsail server in London that keeps its data. Each night it saves the database in S3. AWS sends you an email when something is wrong. Read [the guide of the demo](../README.md) first, because the tools, the sign-in and the state of Terraform are the same.

**Nobody has released this yet.** The tests use a false AWS.

| Part               | Function                                                                      |
| ------------------ | ----------------------------------------------------------------------------- |
| `terragrunt.hcl`   | The settings                                                                  |
| `../modules/store` | The server, its fixed address, its firewall, the copies and the alerts        |
| `start.sh`         | Starts Primrow, PostgreSQL, OpenSearch and Caddy on the server                |
| `test.sh`          | Tests `start.sh` and the copies. It needs Docker and Node, but no AWS account |

## What it costs

| Part                                                            | Dollars each month |
| --------------------------------------------------------------- | ------------------ |
| Server with 4 GB of memory, 80 GB of disk and 4 TB of traffic   | 24                 |
| [Check of the address](https://aws.amazon.com/route53/pricing/) | 1 to 2.75          |
| Copies in S3                                                    | Less than 1        |

The alerts cost nothing. [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/) gives 10 metrics, 10 alarms and 1,000,000 requests each month without a cost, and [SNS](https://aws.amazon.com/sns/faqs/) gives 1,000 emails. This server uses 2 metrics, 3 alarms and approximately 9,000 requests, with 1 store and with 50 stores.

You get an email when the full AWS account costs more than 50 dollars in a month. The alert of the demo counts all Lightsail servers, so set `alert_dollars = 45` in `demo/terragrunt.hcl` too.

## Release it

1. Do the steps 1 and 3 of [the demo](../README.md#release-it), if you did not do them before. Then go to `infra/store`.

2. Give your settings. The domain must not be one that the demo uses.

   ```sh
   export AWS_PROFILE=your-profile
   export PRIMROW_AWS_ACCOUNT=123456789012
   export PRIMROW_STORE_DOMAIN=search.example.com
   export PRIMROW_ALERT_EMAIL=you@example.com
   export PRIMROW_DNS_ZONE=example.com
   ```

   `PRIMROW_DNS_ZONE` is the Route 53 zone of your domain in this account. If you have none, write `export PRIMROW_DNS_ZONE=`, and make the record that the output `dns_record` shows.

3. Read the plan, then make the server.

   ```sh
   terragrunt plan
   terragrunt apply
   ```

4. Open the link in the email from AWS. Without this, you get no alerts.

5. Do not leave out this step. AWS sends an email only when the state of an alert changes, so it does not tell you about a server that never started. After some minutes, open `https://search.example.com/readyz`. Then open the server in the Lightsail console, select **Connect using SSH**, and look for the word `Sent` in the log. It proves that the first copy is in S3.

   ```sh
   sudo tail -n 5 /var/log/primrow.log
   ```

6. Connect [your Shopify app](../../docs/shopify.md#use-your-own-app). Write its settings into `/opt/primrow/.env`, and start Primrow again:

   ```sh
   cd /opt/primrow
   sudo nano .env
   sudo docker compose up --detach --wait
   ```

   Keep the `ENCRYPTION_KEY` in your password manager too. It is not in the copies, and without it each merchant must open the app again.

**Did the first start stop?** Look for the error in `/var/log/primrow.log`.

- If the folder `/opt/primrow` has a file `.env`, start Primrow again, and then send the first copy:

  ```sh
  sudo /opt/primrow/infra/store/start.sh
  sudo /opt/primrow/scripts/server.sh copy
  ```

- If not, the server has no data yet. Delete it in the Lightsail console, and run `terragrunt apply` again.

## Release a new version

Do this on the server, and not with Terraform:

```sh
sudo /opt/primrow/scripts/server.sh update
```

[The guide](../../docs/self-hosting.md#update) tells what it does and how it goes back. `terragrunt apply` changes only the parts around the server, and refuses a change that deletes the server or the copies. Give all settings of step 2 again before you use it. With an empty `PRIMROW_DNS_ZONE`, Terraform removes the DNS record that it made, and the search stops.

**Does the server come from a version without the emails about stores?** Terraform does not change the settings on a server. So do these steps one time:

1. Update the server as above, and use `terragrunt apply`. It shows the `alerts_topic`. The alert `does-not-check-stores` comes until you complete step 2.
2. On the server, write the settings and the regular check:

   ```sh
   printf 'ALERTS_URL=%s\nALERTS_TOPIC=%s\n' https://sns.us-east-1.amazonaws.com/ YOUR-ALERTS-TOPIC | sudo tee -a /opt/primrow/.env
   echo '*/5 * * * * root /opt/primrow/scripts/server.sh watch >>/var/log/primrow.log 2>&1' | sudo tee -a /etc/cron.d/primrow
   ```

   Without news, no email shows that the topic is correct. With a wrong topic, the alert `does-not-check-stores` comes after the first news, and the news stays on the server until you correct the topic.

## When you get an alert

| Alert                    | Cause                                                                            | First step                                                                                                         |
| ------------------------ | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `news about your stores` | A store has a problem, or is good again                                          | The email tells it. `sudo /opt/primrow/scripts/server.sh stores` shows all stores, with the domains of their shops |
| `does-not-check-stores`  | In 15 minutes, 2 of 3 checks of the stores failed, or their email did not go out | `sudo tail -n 20 /var/log/primrow.log`. If you also get `does-not-answer`, do that one first                       |
| `does-not-answer`        | Primrow did not answer for 5 minutes                                             | `cd /opt/primrow && sudo docker compose ps`, and then `sudo docker compose logs --tail 50 server`                  |
| `has-no-new-copy`        | No copy for 26 hours, or less than 20% of the disk is free                       | `sudo tail -n 20 /var/log/primrow.log` and `df -h /`. `sudo docker image prune` removes the images of old versions |
| The cost                 | The account costs too much in this month                                         | The page **Billing and Cost Management** in the AWS console                                                        |

You get an email again when a problem ends. Only the cost has none.

The server examines the stores every 5 minutes. It sends the email about a store at the second check with the same problem, so you get it 5 to 10 minutes after the problem starts. [The guide](../../docs/self-hosting.md#see-which-store-has-a-problem) tells what a problem is. One email can have many stores, and the same problem gives no second email. The email has the ID of the store and not its name, because it goes through AWS.

When AWS refuses an email, the server keeps the news and sends it again with each check. Until then, it sends no signal, so you get `does-not-check-stores`. An email can then come two times, but no news gets lost.

An update stops the server while it copies and changes the database. In our test with little data, this needs 2 seconds. One check that fails gives no alert. When the stop is longer than 5 minutes, because the database is large, `does-not-answer` and `does-not-check-stores` can come. Both end after the update.

## Go back to a copy

The newest 14 copies are on the server in `/root/primrow-copies`:

```sh
sudo ls /root/primrow-copies
sudo /opt/primrow/scripts/server.sh restore /root/primrow-copies/2027-01-31-030000.dump
```

**When the server is lost,** make a new one and use the copies in S3. We did not try this with a real account yet.

1. If the broken server still exists, delete it in the Lightsail console. Terraform refuses to do it. The fixed address and the copies stay.

2. Get the newest version in your clone. An older version cannot use the data of a newer one, and `restore` then refuses it.

   ```sh
   git switch main
   git pull
   ```

3. Give all settings of step 2 of the release again, and run `terragrunt apply`. Wait until the log of the new server has the word `Sent`.

4. Write the old `SHOPIFY_APPS` and `ENCRYPTION_KEY` into `/opt/primrow/.env` on the new server.

5. On your computer, look at the copies. **The newest one is from the new server and is empty.** Select the newest one from before the loss, and make a link that operates for 10 minutes:

   ```sh
   bucket="$(terragrunt output -raw copies)"
   aws s3 ls "s3://$bucket/"
   aws s3 presign "s3://$bucket/2027-01-31-030000.dump" --region eu-west-2 --expires-in 600
   ```

6. On the server, get the copy with the link, and go back to it. This also starts Primrow with the settings of step 4.

   ```sh
   sudo sh -c "umask 077 && curl --fail --output /root/old.dump 'the link'"
   sudo /opt/primrow/scripts/server.sh restore /root/old.dump
   ```

AWS lists a copy for 30 days, and deletes it 30 days later. So data about a person stays in the copies for 60 days after you delete it in Primrow. In the second 30 days, and when a different file replaced a copy, you find it with `aws s3api list-object-versions --bucket "$bucket"`.

## Remove it

Terraform refuses to delete the server and the copies. First delete `prevent_destroy` in `../modules/store`, and empty the bucket. The data does not come back after `terragrunt destroy`.

## Limits

- One copy can have 5 GB at most, because S3 accepts no larger file in one request.
- The key of the server is in the state of Terraform and in the start script of the server. It can only add copies, send numbers, and send emails to you.
- One server is one point of failure. Themes show the products of Shopify when it stops.
