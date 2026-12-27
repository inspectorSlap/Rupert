# Deploy the Python worker

The worker runs calculations for Life. It has its own service account with no permissions, its own network with no way out, and accepts calls only from Life. [`main.tf`](main.tf) sets this up on Cloud Run with OpenTofu or Terraform.

1. Build the image in [the folder above](..) for `linux/amd64` and push it to a registry you own.
2. Apply the configuration:

   | Variable | |
   | --- | --- |
   | `project`, `region` | Where it runs |
   | `image` | The image with its digest, ending in `@sha256:…` |
   | `life_invoker` | The service account Life runs as. It can't be a project's default account |

3. Put the service's address in `workerUrl` in the [installation file](../../../../docs/deploy.md#the-installation-file).

Don't share its network with anything else, or give any other account permission to call it.

## Check it

The local tests show that a job can't reach the network or start another process. They can't show that your cloud project is set up the same way. On a test project, check that:

- Life can call the worker, and any other account gets a 403
- code in the worker can't reach an outside address, by name or by number, or any Google service
- the worker's account can't read Firestore, secrets, storage or BigQuery
- two jobs, together or one after the other, see nothing of each other

[`verify-release.mjs`](verify-release.mjs) can hold you to this. Given a private JSON record of your checks, it fails if one is missing, is over a day old, or was made on another commit or image. It checks the record, not the worker.

```sh
node verify-release.mjs IMAGE@sha256:DIGEST /private/path/checks.json
```
