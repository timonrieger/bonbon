# Deploying to prod

Only the infra owner (@timonrieger) deploys prod, by hand, from `main`. GitHub Actions doesn't deploy ([decisions/0009](../decisions/0009-manual-deploys.md)).

## Once per AWS account

Store the OpenRouter key for the category suggestions ([decisions/0011](../decisions/0011-decision-model-for-categories.md)) as a SecureString. Dev and prod in the same account share it; a dev stack without it files items by keywords only.

```sh
aws ssm put-parameter --name /bonbon/openrouter-api-key --type SecureString \
  --value "$(grep '^OPENROUTER_API_KEY=' .openrouter | cut -d= -f2-)"
```

Give the key a spending limit on OpenRouter (the proposal asks for a strict cost limit).

## Every deploy

1. Start the Learner Lab and save fresh credentials, as in [setup.md, step 3](setup.md#3-connect-your-learner-lab-account). The keys stop working when the lab session ends (about 4 hours), so do this each session.
2. Check out the current `main`:

   ```sh
   git switch main && git pull
   ```

3. Deploy the backend, then migrate the database:

   ```sh
   mise run deploy:prod                         # shows the changeset and asks before applying
   BONBON_STACK=bonbon-prod mise run db:migrate
   ```

4. Publish the frontend:

   ```sh
   mise run deploy:web
   ```

   It prints the app's address at the end. Run it after every `deploy:prod` that changes `WebApp` (e.g. its `CustomRules`), too: CloudFront keeps serving the old response for cached files until the next frontend deploy.

   Both tasks ask for confirmation. Without a terminal (a script or an agent), they fail with «task requires confirmation but there was nobody to ask»; pass `--yes` (`mise run --yes deploy:web`). `deploy:prod` then still stops at SAM's own «Deploy this changeset?»: review the changeset it printed and run its `sam deploy` line by hand with `--no-confirm-changeset`, followed by `.mise/tasks/stack/workers.py bonbon-prod`.

5. Check the deploy:

   ```sh
   WEB=$(aws cloudformation describe-stacks --stack-name bonbon-prod \
     --query "Stacks[0].Outputs[?OutputKey=='WebUrl'].OutputValue" --output text)
   curl -sI "$WEB/assets/$(basename packages/web/dist/assets/pdf.worker.min-*.mjs)" | grep -i content-type
   ```

   It must print `application/javascript`. `text/html` means the rewrite rule answers the pdf.js worker with `index.html`, and every PDF upload fails (#80). Every file extension the build emits must be in the rule's exclusion list in `template.yaml`.

6. Run the end-to-end test against prod:

   ```sh
   mise run stack:smoke bonbon-prod
   ```

   It signs up three throwaway users, uploads a receipt through real Textract, corrects it, checks the report, household isolation, invites and leaving, deletes all three accounts (which removes everything it created) and checks that no DLQ holds a message. Run it before a demo or a load test, too: after `stack:workers` turns the queue triggers back on, the first upload took 56 s while the SQS pollers warmed up; the next ones take about 6 s.

## If something fails

- `explicit deny … voc-cancel-cred` or `ExpiredToken`: the lab session has ended. Start the lab, save new credentials (step 1), run the command again.
- The app shows `{"message": "Internal server error"}` and the Lambda logs have no entry for the request: the lab session has ended, so API Gateway can no longer call the Lambdas. It looks like an app bug, but isn't. Start the lab; the app works again without a deploy (turn the worker triggers back on, see below).
- The worker queue triggers are off after a new lab session: `deploy:prod` turns them back on. Without a deploy, run `mise run stack:workers bonbon-prod`.
