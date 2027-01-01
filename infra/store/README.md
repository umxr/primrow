# Host a real store on AWS

Terraform makes one Lightsail server in London that keeps its data. Each night it saves the database in S3. AWS sends you an email when something is wrong. Read [the guide of the demo](../README.md) first, because the tools, the sign-in and the state of Terraform are the same.

**We released this for the first time on 30 December 2026.** The automatic tests use a false AWS.

| Part               | Function                                                                      |
| ------------------ | ----------------------------------------------------------------------------- |
| `terragrunt.hcl`   | The settings                                                                  |
| `../modules/store` | The server, its fixed address, its firewall, the copies and the alerts        |
| `make.sh`          | Makes the server from your computer, and waits until it operates              |
| `add-app.sh`       | Gives the Shopify app of a merchant to the server, from your computer         |
| `start.sh`         | Starts Primrow, PostgreSQL, OpenSearch and Caddy on the server                |
| `protect.sh`       | Prepares the updates of Ubuntu, the log, and a rule for the containers        |
| `release.sh`       | Asks the server for a new version from GitHub Actions                         |
| `test.sh`          | Tests `start.sh` and the copies. It needs Docker and Node, but no AWS account |

## What it costs

| Part                                                          | Dollars each month            |
| ------------------------------------------------------------- | ----------------------------- |
| Server with 4 GB of memory, 80 GB of disk and 4 TB of traffic | 24                            |
| Copies in S3                                                  | Less than 1                   |
| [Emails to sign in](https://aws.amazon.com/ses/pricing/)      | 0.10 to 0.16 for 1,000 emails |
| [Your own terminal](#use-your-own-terminal), if you use it    | 0.05 each time you open it    |

The alerts cost nothing. [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/) gives 10 metrics, 10 alarms and 1,000,000 requests each month without a cost, and [SNS](https://aws.amazon.com/sns/faqs/) gives 1,000 emails. This server uses 3 metrics, 3 alarms and approximately 52,000 requests, with 1 store and with 50 stores.

You get an email when the full AWS account costs more than 50 dollars in a month. The alert of the demo counts all Lightsail servers, so set `alert_dollars = 45` in `demo/terragrunt.hcl` too.

## Release it

You need the same tools and the same profile as [the demo](../README.md#release-it), and Node 24. You do not need the demo.

1. Get the newest version. The server runs the commit of your clone, so the commit must be on GitHub.

   ```sh
   git clone https://github.com/umxr/primrow.git ~/primrow-release &&
     cd ~/primrow-release/infra/store
   ```

   If you have this clone from the demo, get the newest version there:

   ```sh
   cd ~/primrow-release/infra/store && git switch main && git pull
   ```

2. Make the server. The first address is the one of Primrow, and the demo must not use it. The second one gets the alerts.

   ```sh
   export AWS_PROFILE=your-profile
   ./make.sh search.example.com you@example.com
   ```

   The command shows the plan of Terraform, and changes nothing before you answer `yes`. Then it waits until Primrow answers at its address and the first copy of the data is in S3. This usually needs 15 minutes, because AWS limits the speed of a new server. If the command stops, use it again: it continues, and makes no second server.
   - It uses the Route 53 zone `example.com`. Write a different zone as a third value. With `""` it uses none. Then make the DNS record yourself when the command shows it, because the server needs it for its certificate.
   - Did you not release the demo in this account? Then first make the place for the state of Terraform. This needs the settings of [Use Terraform yourself](#use-terraform-yourself).

     ```sh
     terragrunt backend bootstrap
     ```

3. Open the link in the email from AWS. Without this, you get no alerts.

4. At the end, the command asks for the Shopify app of your first merchant. Press Return if you do not have it yet.

We did not try `make.sh` and `add-app.sh` with a real account yet.

### Add the app of a merchant

One server has the apps of many merchants. For each one, [make a Shopify app](../../docs/shopify.md#use-your-own-app), and then use this command on your computer. The address is the one of Primrow:

```sh
./add-app.sh search.example.com
```

It asks for the client ID and the secret, and waits until Primrow uses the app. Primrow stops for some seconds. Use the same command when an app gets a new secret. When Primrow does not start with the new app, the server takes its old settings again. The command cannot examine the secret. If it is wrong, the app does not open in the store, and you use the command again.

The app goes to the server as an encrypted parameter in AWS. The server looks there each minute, and deletes it after the start. Until then, each person who can read the secrets of your AWS account can read it. If the command cannot delete it after a failure, it shows how you do this.

The first app also makes the `ENCRYPTION_KEY`. **Keep this key in your password manager.** It is not in the copies, and without it each merchant must open the app again after you lose the server. Open the server in the Lightsail console, select **Connect using SSH**, and use this command. The server asks for no password: if `sudo` asks for one, you are on a different computer.

```sh
sudo grep '^ENCRYPTION_KEY=' /opt/primrow/.env
```

### Change a setting on the server

The settings are in `/opt/primrow/.env`. Change them with `sudo nano /opt/primrow/.env`, and then start Primrow again:

```sh
cd /opt/primrow && sudo docker compose up --detach --wait
```

**Do you have a public app in the Shopify App Store, for which merchants pay?** The server needs a version after `v0.5.0`, because older versions ignore these settings. First add the app with `add-app.sh`. Then write [the four settings for the payment](../../docs/self-hosting.md#let-merchants-pay-in-shopify) into this file, and start Primrow again. `add-app.sh` cannot send them, but it keeps them. Keep a copy of them together with the `ENCRYPTION_KEY`, because they are not in the copies of the data.

To remove an app, delete its part of `SHOPIFY_APPS`. But [first look if its store still has data](../../docs/shopify.md#when-a-store-leaves). If merchants pay for this app, also delete the four settings for the payment. If you do not, the server does not start.

### Use Terraform yourself

`make.sh` gives these settings to Terraform. Other parts of this guide use `terragrunt` directly, and then you give them yourself. **Give all of them each time,** because an empty value removes a part.

```sh
export AWS_PROFILE=your-profile
export PRIMROW_AWS_ACCOUNT=123456789012
export PRIMROW_STORE_DOMAIN=search.example.com
export PRIMROW_ALERT_EMAIL=you@example.com
export PRIMROW_DNS_ZONE=example.com
export PRIMROW_MAIL_DOMAIN=
```

`PRIMROW_DNS_ZONE` is the Route 53 zone of your domain in this account. If you have none, write `export PRIMROW_DNS_ZONE=`. `PRIMROW_MAIL_DOMAIN` is only for [the emails to sign in](#send-the-emails-to-sign-in). When you use them, always write their domain here, also before `make.sh`.

### When the first start stops

Open the server in the Lightsail console, select **Connect using SSH**, and look for the error in `/var/log/primrow.log`. While `sudo cloud-init status` shows `running`, the first start still operates. Then wait, and do not start a second one.

- If the folder `/opt/primrow` has a file `.env`, start Primrow again, and then send the first copy:

  ```sh
  sudo /opt/primrow/infra/store/start.sh &&
    sudo /opt/primrow/scripts/server.sh copy
  ```

- If not, the server has no data yet. Delete it in the Lightsail console, and use `make.sh` again.

## Release a new version

[GitHub can do this](#release-a-new-version-from-github) after you gave it the access. Without GitHub, do it on the server, and not with Terraform:

```sh
sudo /opt/primrow/scripts/server.sh update
```

[The guide](../../docs/self-hosting.md#update) tells what it does and how it goes back. `terragrunt apply` changes only the parts around the server, and refuses a change that deletes the server or the copies. Give [all settings](#use-terraform-yourself) again before you use it. With an empty `PRIMROW_DNS_ZONE`, Terraform removes all DNS records that it made, and the search stops. With an empty `PRIMROW_MAIL_DOMAIN`, it removes the mail service. Then also delete `SMTP_URL`, `EMAIL_FROM`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` from `/opt/primrow/.env`, and [start Primrow again](#change-a-setting-on-the-server). If not, Primrow offers a sign-in that sends no email. The sign-in with Google also needs the first two, and Primrow does not start when only they are absent. With a different mail domain, no email goes out until AWS finds the new records and `EMAIL_FROM` has the new name.

**Do not change `PRIMROW_STORE_DOMAIN` alone.** Terraform changes the DNS record, but not the settings on the server, so the search stops. Write the new domain as `PRIMROW_DOMAIN` and in `PUBLIC_URL` into `/opt/primrow/.env`, and [start Primrow again](#change-a-setting-on-the-server). The themes of the merchants and your Shopify app also have the old address.

**Keep the server up to date.** Ubuntu installs its security updates each day. It restarts the server at 04:00 (UTC) when an update needs it, and shoppers then get the products of Shopify for some minutes. The other parts need you, so do this each month, but not near 04:00:

```sh
cd /opt/primrow &&
  sudo scripts/server.sh update &&
  sudo docker compose pull postgres &&
  sudo docker compose up --detach --wait &&
  sudo apt-get update &&
  sudo apt-get upgrade
```

When one command fails, the next ones do not run. Correct the cause before you continue: a start after a failed `update` can write wrong data.

- `update` saves the data, and also gets the newest images of Node and Caddy.
- `pull` gets the corrections of PostgreSQL 18, but no new Debian, because that can change the order of texts and break the indexes. The database stops for some seconds.
- `upgrade` also updates Docker, which stops Primrow for a moment.
- OpenSearch changes only with a new version of Primrow.

**Does the server come from a version with the alerts in `us-east-1`, or without the emails about stores?** Terraform does not change the settings on a server. So do these steps one time:

1. Update the server as above, and use `terragrunt apply`. It shows the new `alerts_topic`. Open the link in the new email from AWS. You get alerts until you complete step 3.
2. On the server, write the settings and the regular checks. The last line of a setting counts, so an old one can stay:

   ```sh
   printf 'METRICS_URL=%s\nALERTS_URL=%s\nALERTS_TOPIC=%s\n' https://monitoring.eu-west-2.amazonaws.com/ https://sns.eu-west-2.amazonaws.com/ YOUR-ALERTS-TOPIC | sudo tee -a /opt/primrow/.env
   sudo sed -i '/server.sh watch/d' /etc/cron.d/primrow
   echo '*/5 * * * * root /opt/primrow/scripts/server.sh watch >>/var/log/primrow.log 2>&1' | sudo tee -a /etc/cron.d/primrow
   echo '* * * * * root /opt/primrow/scripts/server.sh answers >>/var/log/primrow.log 2>&1' | sudo tee -a /etc/cron.d/primrow
   ```

   Without news, no email shows that the topic is correct. With a wrong topic, the alert `does-not-check-stores` comes after the first news, and the news stays on the server until you correct the topic.

3. Make a copy. Without it, the alert `has-no-new-copy` stays until the next night:

   ```sh
   sudo /opt/primrow/scripts/server.sh copy
   ```

## Release a new version from GitHub

1. In **Actions**, select **Release the store server**, then **Run workflow**. Write a version, such as `v0.4.0`.
2. The first job examines the version. Its summary has a link to the changes of each version.
3. Read them, then approve the second job. It waits until the server has the version, and shows the result.

**GitHub has no access to the server.** It can only write the ID of the approved commit into AWS. The server looks there each minute, and then runs `server.sh update` itself. So the copy, the way back and the lock are the same as for an update by hand. The server does each request one time, and refuses it in these cases:

- The approval is older than 10 minutes, for example because the server was away.
- The commit is not in the branch `main`, or the server has a newer version. An older version writes wrong data into a newer database.
- An earlier update did not end.
- It is between 03:00 and 04:30 (UTC), because Ubuntu can restart the server at 04:00.

While a different command of `server.sh` runs, the request waits. When a new app stopped Primrow, and it also does not start with its old settings, the server tries it each minute, and no request starts. Then update by hand on the server. A refused request changes nothing. When you cancel the workflow after the approval, the server still does the request. Correct the cause, and start the workflow again.

**When the second job fails,** it shows one of these texts. All people can read this log, so the cause is only on the server, in `/var/log/primrow.log`.

| Text                                   | What to do                                                                                                                                                                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `The server has the version …`         | Usually, this is the old version with its data. Open `/readyz`, then look for the cause in the log. The log has no cause if a restart or a person stopped the command                                         |
| `The update stopped in the middle`     | Select `back` or `keep`, as [the guide](../../docs/self-hosting.md#update) tells                                                                                                                              |
| `The server did not start the request` | The server is away, its disk is full, a different command of `server.sh` ran for more than 10 minutes, or `/etc/cron.d/primrow` has no line `server.sh release`. The server does not start this request later |
| `The update did not end`               | It can still run, or the server stopped during it. `sudo tail -n 20 /var/log/primrow.log` shows it. Do not start a second one before it ends                                                                  |
| `AWS did not give the result`          | GitHub cannot read the result, but the server possibly has the new version. Look at `/readyz` and the log                                                                                                     |

An update from GitHub does not change `shopify.app.toml` in your Shopify app, the images of PostgreSQL, or Ubuntu. The monthly steps above stay necessary.

### Give GitHub the access

You also need the demo in the same AWS account, because one step makes all roles for GitHub. First do [all steps of its guide](../README.md#give-github-the-access). They also make the environment `store` and its role, so only the steps 1 to 3 and 5 here are then left. **Do not make the roles before all three environments exist,** because GitHub makes a missing environment without protection.

Do this one time. Each step needs the one before it. A server that you made with this version already has the lines of step 3.

1. Update the server by hand, as above. It then has the command `release`.
2. Make the two places in AWS. In your clone, get the newest version and give [all settings](#use-terraform-yourself) again. Then:

   ```sh
   terragrunt plan && terragrunt apply
   ```

   The plan must make 2 parameters and change 1 policy, or change nothing if you did this in the guide of the demo. It can also make the role and the policy for [your own terminal](#use-your-own-terminal). It must not change the server.

3. On the server, write the settings and the regular check:

   ```sh
   printf 'RELEASES_URL=%s\nRELEASES_NAME=%s\n' https://ssm.eu-west-2.amazonaws.com/ primrow-store | sudo tee -a /opt/primrow/.env
   echo '* * * * * root /opt/primrow/scripts/server.sh release >>/var/log/primrow.log 2>&1' | sudo tee -a /etc/cron.d/primrow
   ```

   Then use the command one time. It must show no text:

   ```sh
   sudo /opt/primrow/scripts/server.sh release
   ```

4. Does GitHub release your demo from before this version? Then the environment `store` is missing. Make it in the settings of the repository. Permit only the branch `main`, add yourself as a required reviewer, and do not let administrators go around this rule. Then do step 6 of [the guide of the demo](../README.md#give-github-the-access) again in your newest clone. The plan must only add one role and its policy.
5. Read the output `roles` of `infra/access`, and write the role of `store` into the secret `AWS_ROLE` of the environment `store`.

We did not try this with the real server yet.

## Send the emails to sign in

People who work outside of the Shopify admin [sign in with a link in an email](../../docs/people.md#sign-in-without-shopify). Amazon SES sends these emails. Leave this part out if all people use the Shopify admin.

1. Select a name that only Primrow uses, such as `mail.example.com`. Your other emails then do not change, because the rule against false senders (`_dmarc`) is only for this name.

2. Get the newest version in your clone, and give [all settings](#use-terraform-yourself) again, with `export PRIMROW_MAIL_DOMAIN=mail.example.com`. Then run `terragrunt plan && terragrunt apply`. This makes the keys, the DNS records, and a user that can only send emails from this name. Without a `PRIMROW_DNS_ZONE`, make the records of `terragrunt output mail_records` yourself. If the zone already has a `_dmarc` record for this name, `terragrunt apply` stops. Delete that record first, or select a different name.

3. Wait some minutes, and look if AWS found the records:

   ```sh
   aws sesv2 get-email-identity --region eu-west-2 --email-identity mail.example.com \
     --query '[VerifiedForSendingStatus, DkimAttributes.SigningHostedZone, MailFromAttributes.MailFromDomainStatus]'
   ```

   The correct answer is `true`, `dkim.amazonses.com` and `SUCCESS`. If the second value is different, write it as `dkim_zone` into the `inputs` of `terragrunt.hcl`, and run `terragrunt apply` again.

4. At first, SES sends only to addresses that you verified. In the SES console, select the region London, open **View Get set up page**, and click **Request production access**. Select **Transactional**. AWS gives its first answer in 96 hours. Do the last step only after AWS agrees, because an earlier test can fail although all settings are correct.

5. Get the address of the mail service. It has a password, so do not show it to a different person.

   ```sh
   terragrunt output -raw smtp_url
   ```

6. On the server, write it into `/opt/primrow/.env` together with the sender, and [start Primrow again](#change-a-setting-on-the-server). The sender must have the same name after the "@":

   ```sh
   SMTP_URL=smtps://...
   EMAIL_FROM=Primrow <primrow@mail.example.com>
   ```

7. Open the address of your server, and send a link to your own address. Look for the email in Gmail and in Outlook, and make sure that it is not in the spam folder.

We did not try this with a real account yet.

## When you get an alert

| Alert                    | Cause                                                                                    | First step                                                                                                                                   |
| ------------------------ | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `news about your stores` | A store has a problem, lost its app, or is good again                                    | The email tells it. `sudo /opt/primrow/scripts/server.sh stores` shows all stores, with the domains of their shops                           |
| `does-not-check-stores`  | In 15 minutes, 2 of 3 checks of the stores failed, or their email did not go out         | `sudo tail -n 20 /var/log/primrow.log`. If you also get `does-not-answer`, do that one first                                                 |
| `does-not-answer`        | Primrow did not answer at its address for 5 minutes, or its signal did not arrive at AWS | `sudo tail -n 20 /var/log/primrow.log`, and then `cd /opt/primrow && sudo docker compose ps` and `sudo docker compose logs --tail 50 server` |
| `has-no-new-copy`        | No copy for 26 hours, or less than 20% of the disk is free                               | `sudo tail -n 20 /var/log/primrow.log` and `df -h /`. `sudo docker image prune` removes the images of old versions                           |
| The cost                 | The account costs too much in this month                                                 | The page **Billing and Cost Management** in the AWS console                                                                                  |

**Do shoppers see wrong products?** No alert tells this. Use [When a shop has a fault](../../docs/self-hosting.md#when-a-shop-has-a-fault). This command stops Primrow for all shops:

```sh
cd /opt/primrow && sudo docker compose stop server
```

Use this folder and `sudo` also for the other commands of that guide. After the stop, `does-not-answer` and `does-not-check-stores` come after some minutes.

You get an email again when a problem ends. Only the cost has none.

The server examines the stores every 5 minutes. It sends the email about a store at the second check with the same problem, so you get it 5 to 10 minutes after the problem starts. The email about a store that lost its app comes at the first check. [The guide](../../docs/self-hosting.md#see-which-store-has-a-problem) tells what a problem is. One email can have many stores, and the same problem gives no second email. The email has the ID of the store and not its name, because it goes through AWS.

When AWS refuses an email, the server keeps the news and sends it again with each check. Until then, it sends no signal, so you get `does-not-check-stores`. An email can then come two times, but no news gets lost.

An update stops the server while it copies and changes the database. In our test with little data, this needs 2 seconds. One check that fails gives no alert. When the stop is longer than 5 minutes, because the database is large, `does-not-answer` and `does-not-check-stores` can come. Both end after the update.

## Use your own terminal

The firewall refuses SSH from your computer. **Connect using SSH** in the Lightsail console always operates, and you need nothing more. To use the terminal of your computer, connect the server to AWS Systems Manager. The server then opens the connection to AWS, so no port opens to the internet.

**Each person with full access to your AWS account can then control the server from their computer.** AWS CloudTrail records who opens a terminal, but not the commands. Do this one time for each server:

1. Get the newest version in your clone, give [all settings](#use-terraform-yourself) again, and run `terragrunt plan && terragrunt apply`. This makes the role `primrow-store-session`. Stop if the plan changes the server or its ports.

2. On your computer, make an activation. The answer is an ID and then a code. The code is a secret. It operates for one server and for 24 hours.

   ```sh
   aws ssm create-activation --region eu-west-2 --iam-role primrow-store-session \
     --default-instance-name primrow-store --query '[ActivationId, ActivationCode]' --output text
   ```

3. On the server, in the window of **Connect using SSH**, install the agent of AWS and give it the two values. The code does not show while you type it.

   ```sh
   sudo snap install amazon-ssm-agent --classic
   ```

   ```sh
   sudo bash -c 'read -rp "Activation ID: " id; read -rsp "Code: " code; echo
     systemctl stop snap.amazon-ssm-agent.amazon-ssm-agent &&
     /snap/amazon-ssm-agent/current/amazon-ssm-agent -register -code "$code" -id "$id" -region eu-west-2 &&
     systemctl start snap.amazon-ssm-agent.amazon-ssm-agent'
   ```

   The answer must have the words `Successfully registered`, and the ID of the server, which starts with `mi-`.

4. On your computer, install the [Session Manager plugin](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html), and open a terminal with the ID of the server:

   ```sh
   export AWS_PROFILE=your-profile
   aws ssm start-session --region eu-west-2 --target mi-0123456789abcdef0
   ```

You are then the user `ssm-user`, and all commands of this guide with `sudo` operate. AWS closes the terminal after 20 minutes in which you type nothing, also while a command runs. So use **Connect using SSH** for a long command.

This command shows the ID again, and if the server is `Online`:

```sh
aws ssm describe-instance-information --region eu-west-2 \
  --query 'InstanceInformationList[].[Name, InstanceId, PingStatus]' --output text
```

**Did you lose your computer?** First stop its AWS key or its sign-in, because a person who has it can open a new terminal at any time. Then do the next steps on a different computer.

**To stop this access,** do these steps. After you lost the server, only step 2 is necessary.

1. Close the terminals that are open, because the next steps do not close them. The first command shows the ID of each terminal and the ID of its server. Use the second one for each terminal of this server.

   ```sh
   export AWS_PROFILE=your-profile
   aws ssm describe-sessions --region eu-west-2 --state Active --query 'Sessions[].[SessionId, Target]' --output text
   ```

   ```sh
   aws ssm terminate-session --region eu-west-2 --session-id the-id
   ```

2. Remove the server from Systems Manager:

   ```sh
   aws ssm deregister-managed-instance --region eu-west-2 --instance-id mi-0123456789abcdef0
   ```

3. On the server, in the window of **Connect using SSH**, remove the agent:

   ```sh
   sudo snap remove amazon-ssm-agent
   ```

We did not try this with a real account yet.

## Space for the events

The disk has only 80 GB, so this server has two smaller limits than the usual ones:

- **5 million events for all stores together.** Above this number, the server deletes the oldest events of the store with the most events first. The reports lose nothing. The events need approximately 2 GB for usual texts, together with the 3 copies on the server. False events with the longest possible text need up to 14 GB. When S3 refuses the copies, each night adds up to 0.3 GB for usual texts and 3 GB for the longest ones. You get the email `has-no-new-copy` after 26 hours, so correct the cause in the same week.
- **20,000 events for each store and day.** This is sufficient for a store with approximately 20,000 visits each day. Above it, the reports of this store miss the other events of the day, and you get an email.

One address can send only 5% of the number for a day at once, thus 1,000 events, and the same part again during the next 24 hours. When many shoppers of one store share an address, for example in an office, the reports miss the events above it. No alert tells this.

For a store with more visits, change `MAX_EVENTS_PER_DAY` in `/opt/primrow/.env`, and [start Primrow again](#change-a-setting-on-the-server). The new number is for all stores of the server.

The numbers of the reports need more space, and the two limits above do not include it. Each different text of a day and a market makes one line, and most searches repeat a text. A store that reaches its maximum on each day, always with a different text, needs up to 0.5 GB in 25 months for usual texts, and 6 GB for the longest possible ones. The copies need approximately the same again.

**How many stores can this server have?** By calculation, the disk is sufficient for 20 stores that reach the maximum on each day. This is for usual texts, without the products and the search index, and we did not measure the memory and the speed of the search with so many stores. So add the stores one at a time, and look at `df -h /` and `free -m` after each one. The alert `has-no-new-copy` also comes when less than 20% of the disk is free.

## Go back to a copy

S3 has the copy of each day for 30 days. The newest copies are also on the server in `/root/primrow-copies`. The server deletes a copy that S3 has when 3 newer copies exist.

A copy that is only on the server stays longer, until 14 newer copies exist. This is a copy that S3 refused, or one that `update` or `restore` made. While AWS refuses the copies or the signal after them, the server keeps up to 28. When less than 20% of the disk is free, it deletes the oldest ones, but never the newest 14.

```sh
sudo ls /root/primrow-copies
```

Select one, and write its name into this command:

```sh
sudo /opt/primrow/scripts/server.sh restore /root/primrow-copies/2027-01-31-030000.dump
```

An older copy also [brings back old access](../../docs/self-hosting.md#6-save-your-data).

**When the copy is only in S3,** first make a link to it:

1. On the server, this command shows the address of the copies:

   ```sh
   sudo sed -n 's|^COPIES_URL=.*amazonaws.com/|s3://|p' /opt/primrow/.env
   ```

2. On your computer, write this address in place of `s3://the-bucket/`. The first command shows the copies, and the second one makes a link that operates for 10 minutes:

   ```sh
   export AWS_PROFILE=your-profile
   aws s3 ls s3://the-bucket/
   ```

   ```sh
   aws s3 presign s3://the-bucket/2027-01-31-030000.dump --region eu-west-2 --expires-in 600
   ```

3. Do step 6 below. This server still has its settings, so you do not need step 4.

**When the server is lost,** make a new one and use the copies in S3. We did not try this with a real account yet.

1. If the broken server still exists, delete it in the Lightsail console. Terraform refuses to do it. The fixed address and the copies stay.

2. Get the newest version in your clone. An older version cannot use the data of a newer one, and `restore` then refuses it.

   ```sh
   cd ~/primrow-release/infra/store && git switch main && git pull
   ```

3. [Make the server](#release-it) with `make.sh` and the same address. Press Return when it asks for an app.

4. Write the old `SHOPIFY_APPS` and `ENCRYPTION_KEY` into `/opt/primrow/.env` on the new server, and also `MAX_EVENTS_PER_DAY` and `MAX_KEPT_EVENTS` if you changed them. If merchants pay in Shopify, also write [the four settings for the payment](../../docs/self-hosting.md#let-merchants-pay-in-shopify). If you send emails, also write `SMTP_URL` and `EMAIL_FROM`.

5. On your computer, look at the copies. **The newest one is from the new server and is empty.** Select the newest one from before the loss, and use its name in the second command. It makes a link that operates for 10 minutes:

   ```sh
   bucket="$(terragrunt output -raw copies)" && aws s3 ls "s3://$bucket/"
   ```

   ```sh
   aws s3 presign "s3://$bucket/2027-01-31-030000.dump" --region eu-west-2 --expires-in 600
   ```

6. On the server, get the copy with the link, and go back to it. This also starts Primrow with the settings of step 4.

   ```sh
   sudo sh -c "umask 077 && curl --fail --output /root/old.dump 'the link'" &&
     sudo /opt/primrow/scripts/server.sh restore /root/old.dump &&
     sudo rm /root/old.dump
   ```

   The last line deletes the file, because it has data about persons and nothing else deletes it. If a command fails, the file stays: correct the cause, make a new link, and use all three lines again.

AWS lists a copy for 30 days, and deletes it 30 days later. So data about a person stays in the copies for 60 days after you delete it in Primrow. In the second 30 days, and when a different file replaced a copy, you find it with `aws s3api list-object-versions --bucket "$bucket"`.

## Remove it

Terraform refuses to delete the server and the copies. First delete `prevent_destroy` in `../modules/store`, and empty the bucket. The data does not come back after `terragrunt destroy`.

## Limits

- Nobody gets the messages about emails that did not arrive, because `mail.example.com` has no mailbox. The SES console shows their number.
- One copy can have 5 GB at most, because S3 accepts no larger file in one request.
- The key of the server is in the state of Terraform and in the start script of the server. It can only add copies, send numbers, send emails to you, read and answer a request for a new version, and take the app of a merchant that you just sent. The containers cannot read this start script.
- The password of the mail service is in the state of Terraform and in `.env` on the server. A person who takes it can send emails from your domain.
- The server asks its own address each minute, and AWS sends the alert `does-not-answer` when 5 minutes have no answer. No computer outside of AWS London asks. So this alert can miss a fault that only people outside have, for example in the network between them and AWS.
- All alerts are in the region of the server. When this region has a fault, you possibly get no email.
- One server is one point of failure. Themes show the products of Shopify when it stops.
- Each person or program with the GitHub sign-in of the reviewer can approve a release. It can only start a newer version from `main`.
