# Host the public demo on AWS

Terraform makes one Lightsail server in London, and Terragrunt gives it the settings of your account. The server runs Primrow, the demo, PostgreSQL, OpenSearch and [Caddy](https://caddyserver.com), which gets the HTTPS certificates. It has only invented data.

All parts are below one domain:

| Address            | Content                                                                                                   |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `example.com`      | The home page. The server builds it from the folder `apps/site`                                           |
| `example.com/demo` | The demo                                                                                                  |
| `example.com/docs` | The documentation of Primrow. The server builds it from the folder `docs/`, so a new text needs a release |
| `api.example.com`  | Primrow: the API and the admin portal                                                                     |
| `demo` and `www`   | They go to the addresses above                                                                            |

**Do not use it for a real store.** Each release deletes the server and its data, and makes a new one. For a real store on AWS, read [Host a real store on AWS](store/README.md). For a different computer, read [Run Primrow on your own server](../docs/self-hosting.md).

| Part                  | Function                                                                                   |
| --------------------- | ------------------------------------------------------------------------------------------ |
| `root.hcl`            | The region, the AWS account, and the place of the Terraform state                          |
| `demo/terragrunt.hcl` | The settings of the demo                                                                   |
| `modules/server`      | The server, its fixed address, its firewall, and an email when it costs too much           |
| `demo/start.sh`       | Starts the containers on the server. You can also use it on a server without AWS           |
| `demo/release.sh`     | Releases a new version from GitHub Actions                                                 |
| `access`              | Lets GitHub Actions replace the server of the demo, and ask the store server for a version |

## What it costs

The server has 2 GB of memory and costs 12 dollars each month, with 3 TB of traffic. In a test on a laptop, the containers without Caddy used 1.15 GB. The build of the pages needs 1 GB more for a short time, so Terraform also adds 2 GB of swap. Add swap to a server without AWS too. The public demo runs on this server. When the memory is not sufficient, set `size = "medium_3_0"` in `demo/terragrunt.hcl` for 4 GB and 24 dollars, and `alert_dollars = 30`. The state in S3 costs less than 1 dollar. A Route 53 zone for your domain costs 0.50 dollars. AWS has no hard limit for the cost: more traffic costs more, and the alert only sends an email.

## How many visitors it can have

Expect 100 visitors for a short time, and 35 to 50 for a long time. These are visitors who search at the same time.

The processor is the limit. AWS gives this server [20% of its processors all the time](https://docs.aws.amazon.com/lightsail/latest/userguide/baseline-cpu-performance.html). For more, the server uses a reserve, which grows while few people search. The plan with 4 GB has the same 20%.

We measured this for 18 seconds to 2 minutes, with 110 products and a search from each visitor every 2 to 3 seconds:

| Server                                    | Visitors | 95% of the answers in | Searches that got an error |
| ----------------------------------------- | -------- | --------------------- | -------------------------- |
| Demo server, 8 minutes after its start    | 100      | 45 ms                 | 0%                         |
| Demo server, 1 minute after its start     | 100      | 1,017 ms              | 7%                         |
| Laptop, search engine with 0.4 processors | 35       | 230 ms                | 0%                         |
| Laptop, search engine with 0.4 processors | 50       | 420 ms                | 0%                         |
| Laptop, search engine with 0.4 processors | 70       | 1,277 ms              | 1%                         |
| Laptop, search engine with 0.4 processors | 100      | 2,105 ms              | 12%                        |

- The laptop shows the order of size for a server without a reserve, and not exact limits. Only its search engine had less processor time. On a real server, all programs share the processors, so it can have fewer visitors.
- On the demo server, all visitors of the test had one address, and Primrow limits each address. Real visitors have different addresses.
- Primrow refuses a search that waits for more than 1 second, and stops one that needs more than 2 seconds with this wait. These are the errors.

A new search engine is slow in its first minutes, and the reserve needs hours to grow. Before `start.sh` opens the site for the first time, it searches until the answers are fast, for 60 seconds at most. This helps the first visitor, but it is not sufficient for many visitors. So release some hours before you expect many visitors. We did not prove that a small reserve was a part of the errors after the start. In the Lightsail console, **Metrics** shows the reserve as **CPU burst capacity**.

## Release it

You need [Terraform](https://developer.hashicorp.com/terraform/install) 1.10 or later, [Terragrunt](https://docs.terragrunt.com/getting-started/install/) 1.0 or later, the AWS CLI with a profile for your account, and a domain.

If you use `aws login` and not a permanent key, make a second profile. The state storage of Terraform 1.14 cannot read a sign-in of `aws login`, so the AWS CLI gives it the keys:

```sh
aws login --profile your-login
aws configure set credential_process "aws configure export-credentials --profile your-login --format process" --profile your-profile
```

1. Get the version that you want to release. The server runs the commit of your clone, so the commit must be on GitHub.

   ```sh
   git clone https://github.com/umxr/primrow.git ~/primrow-release &&
     cd ~/primrow-release/infra/demo
   ```

2. Give your settings. With a different account in the profile, each `terragrunt` command stops before it changes something.

   ```sh
   export AWS_PROFILE=your-profile
   export PRIMROW_AWS_ACCOUNT=123456789012
   export PRIMROW_DOMAIN=example.com
   export PRIMROW_ALERT_EMAIL=you@example.com
   export PRIMROW_DNS_ZONE=example.com
   ```

   `PRIMROW_DNS_ZONE` is only for a domain with a Route 53 zone in this account. Terraform then makes the DNS records. If you made these records by hand before, delete them first.

3. Make the place for the state. Do this only one time.

   ```sh
   terragrunt backend bootstrap
   ```

4. Read the plan, then make the server.

   ```sh
   terragrunt plan && terragrunt apply
   ```

5. Without `PRIMROW_DNS_ZONE`, make the four DNS records that the output `dns_records` shows. Do not put a proxy or a CDN in front of them. If you do, all visitors share one limit.

The server needs some minutes for the installation. Then open `https://api.example.com/readyz`, `https://example.com` and `https://example.com/demo`.

`https://example.com/status` tells if [the server for stores](store/README.md) operates. It asks `https://app.example.com/readyz`, so it shows a stop when you have no server with this address.

## Look for a problem

Open the server in the Lightsail console, and select **Connect using SSH**. No other computer can use SSH.

- `sudo tail -n 50 /var/log/primrow.log` shows the installation.
- `cd /opt/primrow && sudo PRIMROW_DOMAIN=example.com ./infra/demo/start.sh` starts it again when `start.sh` stopped. Use your domain. When the log shows an earlier error, make a new server: `terragrunt apply -replace=aws_lightsail_instance.server`.
- `cd /opt/primrow && sudo COMPOSE_FILE=compose.yaml:infra/demo/compose.yaml docker compose ps` shows the containers.

## Release a new version

Run `git pull` in your clone and give all settings of step 2 again. Without `PRIMROW_DNS_ZONE`, Terraform removes the DNS records that it made. Then run `terragrunt plan && terragrunt apply` again. The address stays the same, but the demo is away for some minutes. Do not release more than 5 times in one week, because Let's Encrypt gives only 5 certificates for the same names in that time.

Do not use `scripts/server.sh update` here. It is for [servers that you host for stores](../docs/self-hosting.md), and it refuses a complete server of the demo.

## Release a new version from GitHub

The workflow **Release the demo** does this without a permanent AWS key:

1. In **Actions**, select **Release the demo**, then **Run workflow**. Write a version, such as `v0.2.0`.
2. The first job shows which parts change. It can only read from AWS.
3. Read them, then approve the second job. It replaces the server, and waits until the demo operates.

GitHub can only replace the server. When a version also changes the address, the DNS records or the alert, the first job stops, and a person must release this version as above. The log is public, so it shows only the names of the parts.

**If the second job stops,** the demo can be without a server, and the workflow cannot repair it. A person does this on a computer with full access. First select the version that you released, because Terraform releases the commit of your clone:

```sh
git fetch --tags && git checkout v0.2.0
```

Then give all settings again, as above, but do not run `git pull`.

- The step **Replace the server** failed: run `terragrunt plan && terragrunt apply`. If Terraform tells that the state has a lock, make sure that no release runs. Then run `terragrunt force-unlock` with the ID from the message.
- The step **Wait until the demo operates** failed: look for a problem as above, or make the server again with `terragrunt apply -replace=aws_lightsail_instance.server`. A new run of the workflow only tells that the demo already has this version.

After the repair, run `git switch main`.

### Give GitHub the access

Do this one time, and in this sequence. The tag `server` of each server limits the access, so the tags come first. GitHub makes a missing environment without protection, so the environments come before the roles.

1. Release a version that has the folder `infra/access`, as above. The demo then has its tag.
2. **Do you also have a store server in this account?** Run `terragrunt apply` for it, with all its settings. Without its tag, GitHub could give it the tag of the demo and then delete it.
3. Look at the tags. The demo must have `primrow-demo`, and no server can have `None`.

   ```sh
   aws lightsail get-instances --region eu-west-2 --query "instances[].[name, tags[?key=='server'] | [0].value]" --output text
   ```

4. In the settings of the repository, make the environments `demo-plan`, `demo` and `store`. Permit only the branch `main` for each. For `demo` and `store`, add yourself as a required reviewer, and do not let administrators go around this rule. Make `store` also without [a store server](store/README.md#release-a-new-version-from-github), because the next steps make its role.
5. Also there, make a rule for the tags `v*` that refuses to change or delete a tag. Do not refuse new tags, because the job **Versions** makes them.
6. Look up how GitHub names your repository, and make the three roles. Use the settings of the first release.

   ```sh
   export PRIMROW_GITHUB_SUBJECT="$(gh api repos/umxr/primrow/actions/oidc/customization/sub --jq .sub_claim_prefix)"
   cd ../access && terragrunt plan && terragrunt apply
   ```

7. Give each environment the secret `AWS_ROLE` with its role from the output `roles`.
8. Give the repository the variables `PRIMROW_DOMAIN` and `PRIMROW_DNS_ZONE`, and the secrets `PRIMROW_AWS_ACCOUNT` and `PRIMROW_ALERT_EMAIL`.

Be ready to repair the demo during the first release from GitHub. No test shows how AWS examines the tag of a new server, and a refusal comes after the old server is gone.

## Remove it

`terragrunt destroy` removes the server, its address, the alert, and the DNS records that Terraform made. If you made the DNS records by hand, delete them. Also empty and delete the bucket `primrow-terraform-` with your account number. It keeps old versions, and AWS deletes only an empty bucket.

## Test a change

```sh
terraform -chdir=infra/modules/server init
terraform -chdir=infra/modules/server test
terraform -chdir=infra/modules/access init
terraform -chdir=infra/modules/access test
bun run test demo-release
infra/demo/test.sh
```

The tests need no AWS account. `test.sh` needs Docker, and starts the full demo with certificates that Caddy signs itself.
