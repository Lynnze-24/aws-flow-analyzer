# AWS Flow Analyzer

Turns Terraform code into a flow chart: every service in it, and how they work together. It is live on
[flow.astrids.dev](https://flow.astrids.dev), with my [Personal Assistant](https://github.com/Lynnze-24/aung-assistant)
as the example on the front page.

- **Write Terraform** in the editor and see its flow while you type.
- **Connect a GitHub repository** and get a new chart with every push. Older charts stay, so you can see how the
  architecture grew.
- **Click a service** to see what it talks to and the code that says so, side by side.
- **Every AWS resource type** that Terraform can create is known, and so are the types of 426 other providers.
- **Sign in** with an email address, Google or GitHub.

The code is only read. Terraform never runs on it, and nothing in it is started.

## How a chart is made

```mermaid
flowchart LR
  code[Terraform files] --> parser[Parser<br>hcl.ts]
  parser --> values[Names, variables,<br>references<br>eval.ts]
  values --> services[Resources become<br>services<br>rules.ts, catalog.ts]
  values --> policies[Permissions<br>policy.ts]
  services --> flow[Who calls whom<br>flow.ts]
  policies --> flow
  flow --> chart[Chart]
```

A Terraform project has many more resources than services. A Lambda function alone comes with a role, policies, a log
group and permissions. The engine folds those into the service they belong to, and reads the arrows out of the code:

- a trigger, such as an event source mapping, a schedule or a subscription,
- a permission, such as `dynamodb:PutItem` on a table, which becomes "writes to",
- a value that one resource hands to another, such as the address of a queue.

"Every resource" shows them all, unfolded. The engine is plain TypeScript without dependencies ([engine/src](engine/src)),
and the same code runs in the browser for the editor and in Lambda for pushes.

The list of resource types comes from the providers themselves. [test/engine.test.ts](test/engine.test.ts) checks that all
1,775 resource types and 690 data sources of version 6.75 of the AWS provider are recognised and get a place on the
chart. For AWS, the arrows know what the services do. For other providers, arrows come from the references between
resources, and a type that is newer than the list gets a plain box.

## How it runs

```mermaid
flowchart LR
  people[Visitors] --> cf[CloudFront]
  github[GitHub push] --> cf
  cf --> s3[S3<br>website]
  cf --> gw[API Gateway] --> api[Lambda<br>api]
  api --> cognito[Cognito<br>email and password]
  api --> db[(DynamoDB)]
  api -->|a push| queue[SQS] --> draw[Lambda<br>draw]
  draw -->|reads the commit| repo[GitHub]
  draw --> charts[S3<br>charts]
  draw --> db
```

| AWS service | What it does here |
|---|---|
| CloudFront, S3 | The website, and one address for everything |
| API Gateway, Lambda | `api` answers the website and GitHub, `draw` makes the chart of a push, `stop` is the safety stop |
| Cognito | Accounts with an email address and a password |
| DynamoDB, S3 | Accounts, projects and the list of charts; the charts themselves |
| SQS | Pushes wait here, so many at once are drawn one after another |
| WAF | Stops an address that sends too many requests. It is part of CloudFront's Free plan |
| Budgets, EventBridge Scheduler, SNS | Trigger the safety stop |
| CloudWatch | Logs, and the alarm that takes a bad version back |
| CodeBuild, CodeDeploy | Test, build and release every change |
| Systems Manager Parameter Store | The keys of the GitHub App and the Google client, encrypted |

How private code stays private:

- The GitHub App can read the repositories its owner chooses, and change nothing. Code is read with a key for that one
  repository, which GitHub ends after an hour.
- Before every chart, the app asks GitHub if the owner of the project may still read the repository.
- Only `.tf`, `.tofu` and `.tf.json` files and templates are read. Files with values (`.tfvars`) and state files are not.
- Every push from GitHub is checked against its signature. Sessions are stored as a hash.

## How it is deployed

A push to `main` starts CodeBuild through GitHub Actions, without a stored key. It tests, builds and plans.
[check-plan.mjs](scripts/check-plan.mjs) then refuses a plan that changes permissions, budgets, data, accounts, the address
or the safety stop: those are applied by hand. CodeDeploy gives a new version of the API to 10% of the requests, and to
all of them five minutes later. If it crashes, everyone goes back to the previous version.

## What is where

| | |
|---|---|
| [engine/](engine) | From Terraform code to a flow, and the list of all resource types |
| [web/](web) | The website, with React, React Flow and CodeMirror |
| [api/](api) | The three functions |
| [infra/](infra) | Terraform for all of it |
| [pipeline/](pipeline) | Terraform for the pipeline and its permissions. Applied by hand, so the pipeline can't change itself |
| [scripts/](scripts) | The plan check, the release step, the setup page and helpers |

## Try it without AWS

```bash
npm ci && npm test
```

Draw the chart of a folder in the terminal:

```bash
npm run chart -- path/to/terraform
```

Or run the website with pretend services, each command in its own window. Sign-ins work at once, and the code in emails
is always 123456:

```bash
npm run local
```

```bash
npm run dev
```

## Put it in your own AWS account

You need Node.js 24, Terraform 1.11 or newer, the AWS command line and the GitHub command line.

**1. The pipeline.** Copy `terraform.tfvars.example` to `terraform.tfvars` in both `pipeline/` and `infra/`, and fill them
in, with your own `domain` and `showcase_repository` in `infra/`. If the account has no sign-in for GitHub Actions yet,
create one: [pipeline/main.tf](pipeline/main.tf) expects it.

```bash
cd pipeline && terraform init && terraform apply
```

**2. The app.** The first time is by hand. The bucket's name is what step 1 printed as `state_bucket`. Its `website_role`
goes into `infra/terraform.tfvars`: AWS gives no certificate to a sign-in from `aws login`, but it does to this role.

```bash
npm ci && npm run build
```

```bash
cd infra && terraform init -backend-config="bucket=BUCKET" -backend-config="region=ap-southeast-1"
```

The certificate comes first. Add the record from `certificate_record` to the DNS of your domain, then apply the rest, and
add `site_record`:

```bash
terraform apply -target=aws_acm_certificate.site
```

```bash
terraform apply
```

**3. GitHub and Google.** This opens a page on your computer that creates the GitHub App with everything filled in, and
stores its keys, and those of a Google client, encrypted in AWS:

```bash
npm run setup
```

**4. Connect the pipeline.** From now on, a push to `main` deploys.

```bash
gh secret set AWS_ROLE --body "$(terraform -chdir=pipeline output -raw github_role)"
```

```bash
gh variable set AWS_REGION --body ap-southeast-1
```

## Costs and the safety stop

Nothing runs around the clock, so without visitors it costs almost nothing. CloudFront is on its Free plan, which has no
charge for traffic. Sign-ups, sign-ins, saves and pushes have daily limits ([limits.ts](api/src/limits.ts)).

The safety stop ([infra/safety.tf](infra/safety.tf)) sets both functions to zero copies when the app has used $15 in
total, when a charge would reach the card, or shortly before the AWS credits expire. AWS updates these sums only every 8
to 12 hours. The stop stays on until `terraform apply` is run by hand.

## Icons

The AWS icons are from the [AWS Architecture Icons](https://aws.amazon.com/architecture/icons/). This project is not made
or endorsed by Amazon Web Services or HashiCorp.
