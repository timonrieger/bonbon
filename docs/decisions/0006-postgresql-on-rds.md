# 0006 PostgreSQL on RDS instead of DynamoDB

**Status:** accepted · Supersedes [0002](0002-dynamodb-single-table.md) · Amends [0001](0001-learner-lab-constraints.md) · Network and credentials: [0007](0007-worker-split-and-db-credentials.md)

## Context

The reports (totals per month, category and store, receipt lists, household membership) are relational queries. In DynamoDB every access pattern has to be designed into the keys, and monthly totals would need our own Streams aggregation. The team decided to switch to SQL and accept the cost of an always-on instance.

Feasibility tests in the Learner Lab (2026-11-02, 2026-11-03 and 2026-11-06):

- RDS PostgreSQL 18 on `db.t4g.micro`, Single-AZ, 20 GB gp3, encrypted, not public: works in the default VPC. The tests used the `default` DB subnet group.
- Correction (2026-11-14): the original notes said own DB subnet groups fail; the error wasn't recorded. Retested: creating an own subnet group works. The `default` group only exists in accounts where an instance was once launched without a subnet group, and its name is reserved ("Subnet group name default is reserved"), so a fresh Learner Lab account can't deploy a template that references it.
- A Lambda with `LabRole` runs in the default VPC and connects (TCP 20 ms; login plus first query 216 ms on a cold start, about 40 ms warm). `max_connections` is 79.
- Blocked: Aurora Serverless v2 (with or without Data API), Aurora DSQL (`dsql:CreateCluster` missing for `voclabs` and `LabRole`), RDS IAM database authentication (`LabRole` has no `rds-db:connect`; login fails with "PAM authentication failed").
- From inside the VPC without NAT, Textract, Secrets Manager and SNS are unreachable (calls hang until the connect timeout). S3 works through a free gateway endpoint.
- A split worker works without NAT or paid endpoints: S3 → SQS → Textract Lambda outside the VPC → SQS → database Lambda inside the VPC → PostgreSQL (see 0007).
- Driver: pg8000 (pure Python, no native build for Lambda).
- A publicly accessible RDS would avoid the VPC, but Lambdas have no fixed IPs, so port 5432 would be open to the internet. Rejected.

## Decision

- Amazon RDS for PostgreSQL 18, `db.t4g.micro`, Single-AZ, 20 GB gp3, encrypted, not publicly accessible. One instance per stack (`bonbon-<stage>`) with its own DB subnet group over the same default-VPC subnets as the Lambdas (amended 2026-11-14, was `default`).
- PostgreSQL rather than MySQL: `date_trunc` and `FILTER` for reports, native `uuid`, `CHECK` constraints and partial unique indexes, transactional schema migrations. Rather than Aurora: the smallest Aurora instance costs several times more and its extras are blocked or not needed.
- Lambdas that use the database run in the VPC with their own security group; the database security group allows port 5432 only from it. VPC and subnet ids are stack parameters looked up by `.mise/tasks/stack-params.py`, never hard-coded.
- TLS with certificate and hostname verification against the RDS CA bundle shipped in `bonbon/certs/global-bundle.pem`.
- Normalized tables instead of a single table (see [architecture.md](../architecture.md#data-model)). Monthly totals are computed with SQL `GROUP BY` at query time; the DynamoDB Streams aggregation is dropped. Invite codes expire via `expires_at` instead of DynamoDB TTL.
- No RDS Proxy. Each Lambda container reuses one connection; the sum of reserved concurrency of all database Lambdas stays well below 79 (today 66 on a dev stack, 56 on prod).
- Schema changes are numbered SQL files in `packages/api/src/bonbon/migrations/`, each applied in one transaction and recorded in `schema_migrations`. A migration Lambda inside the VPC runs them; `mise run db:migrate` invokes it, and `mise run stack:up` calls that automatically. CI can't reach the private database and doesn't deploy anyway (0004).
- Dev stacks: `BackupRetentionPeriod: 0`, `DeletionProtection: false`, `DeletionPolicy`/`UpdateReplacePolicy: Delete`.
- Prod (added 2026-11-17, after the first prod deploy): `DeletionPolicy`/`UpdateReplacePolicy: Snapshot` and `BackupRetentionPeriod: 7`, chosen per stage with `!If IsProd`. That needs the `AWS::LanguageExtensions` transform, because plain CloudFormation allows no functions in `DeletionPolicy`. Tested in the Learner Lab: backup retention > 0 and manual snapshots work.

## Consequences

- The instance costs money while idle: about 11.70 USD/month compute plus 2.30 USD storage, plus 0.80 USD for two secrets. Stopped, only storage and secrets remain (about 3.10 USD). Dev databases are stopped (`mise run db:stop`) or deleted (`mise run stack:down`) when not in use; AWS restarts a stopped instance after 7 days.
- Every developer who runs `stack:up` gets their own database and its cost.
- Switching from `default` to the own subnet group replaces the database. Because the instance has a fixed name, an existing dev stack has to be deleted (`mise run stack:down`) and deployed again (`mise run stack:up`) once.
- Lambdas in the VPC have no internet access; anything that calls Textract, SNS or Secrets Manager stays outside (0007).
- Deleting a stack takes up to about 20 minutes because AWS releases the Lambda network interfaces slowly; the security groups wait for that.
- Deleting `bonbon-prod` leaves a final snapshot (storage cost until someone deletes it); restoring means a new instance from that snapshot. Point-in-time restore covers the last 7 days.
- The database is a single instance that doesn't scale automatically. Multi-AZ, read replicas and RDS Proxy are the production upgrade path and are documented as a known limitation.

## Tests

moto can't fake PostgreSQL and Docker is ruled out (0004). The tests start a throwaway PostgreSQL server instead (`tests/pg.py`): mise installs the same version as RDS as a tool of `packages/api` (prebuilt, no Docker), the real migrations run as the superuser, and the code under test connects as `bonbon_app`. So the SQL, the constraints and the grants are tested, not a stand-in. Until 2026-12-05 the route tests replaced the repo layer with in-memory fakes; `pgserver`, the candidate named here before, has no build for Python 3.14.
