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

3. Read the plan, then make the server.

   ```sh
   terragrunt plan
   terragrunt apply
   ```

4. Open the link in the email from AWS. Without this, you get no alerts.

5. After some minutes, open `https://search.example.com/readyz`. Then open the server in the Lightsail console, select **Connect using SSH**, and look for the word `Sent` in the log. It proves that the first copy is in S3.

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

## Release a new version

Do this on the server, and not with Terraform:

```sh
sudo /opt/primrow/scripts/server.sh update
```

[The guide](../../docs/self-hosting.md#update) tells what it does and how it goes back. `terragrunt apply` changes only the parts around the server, and refuses a change that deletes the server or the copies.

## When you get an alert

| Alert             | Cause                                                      | First step                                                                                                         |
| ----------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `does-not-answer` | Primrow did not answer for 5 minutes                       | `cd /opt/primrow && sudo docker compose ps`, and then `sudo docker compose logs --tail 50 server`                  |
| `has-no-new-copy` | No copy for 26 hours, or less than 20% of the disk is free | `sudo tail -n 20 /var/log/primrow.log` and `df -h /`. `sudo docker image prune` removes the images of old versions |
| The cost          | The account costs too much in this month                   | The page **Billing and Cost Management** in the AWS console                                                        |

Primrow sends an email again when the first two are correct.

## Go back to a copy

The newest 14 copies are on the server in `/root/primrow-copies`:

```sh
sudo ls /root/primrow-copies
sudo /opt/primrow/scripts/server.sh restore /root/primrow-copies/2027-01-31-030000.dump
```

**When the server is lost,** use the copies in S3. They stay for 30 days, or 60 days when a newer file has the same name. The server cannot read them, so your computer makes a link that operates for 10 minutes:

```sh
terragrunt apply
bucket="$(terragrunt output -raw copies)"
aws s3 ls "s3://$bucket/"
aws s3 presign "s3://$bucket/2027-01-31-030000.dump" --region eu-west-2 --expires-in 600
```

Write the old `SHOPIFY_APPS` and `ENCRYPTION_KEY` into `.env` on the new server. Then get the copy with the link, and go back to it:

```sh
sudo curl --fail --output /root/old.dump 'the link'
sudo /opt/primrow/scripts/server.sh restore /root/old.dump
```

## Remove it

Terraform refuses to delete the server and the copies. First delete `prevent_destroy` in `../modules/store`, and empty the bucket. The data does not come back after `terragrunt destroy`.

## Limits

- One copy can have 5 GB at most, because S3 accepts no larger file in one request.
- The key of the server is in the state of Terraform and in the start script of the server. It can only add copies and send one number.
- One server is one point of failure. Themes show the products of Shopify when it stops.
