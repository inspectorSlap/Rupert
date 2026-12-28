# Google Cloud

What each agent's project needs before you [deploy](deploy.md). The permissions and services here are the ones the author's own agents run with. Life has been set up from this page on a new project. The other agents haven't, so expect a missing step or two.

You need the [`gcloud` command](https://cloud.google.com/sdk/docs/install) and the Firebase CLI, both signed in to the account that owns the projects.

**Count your projects first.** Google limits how many projects one billing account can pay for, often to five. All five agents would use five. In the console, **Billing** > **Account management** lists the ones you have. You can unlink one you no longer use, or [ask for more](https://support.google.com/code/contact/billing_quota_increase).

## For each agent

Do this once for every agent you chose. Replace `PROJECT` and the agent's name.

1. **Make a Firebase project** on the Blaze plan. In it, create a Firestore database called `(default)` in native mode.
2. **Turn on the services** that every agent uses:

   ```sh
   gcloud services enable --project=PROJECT \
     cloudfunctions.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
     run.googleapis.com eventarc.googleapis.com pubsub.googleapis.com cloudscheduler.googleapis.com \
     firestore.googleapis.com secretmanager.googleapis.com firebaserules.googleapis.com \
     firebasehosting.googleapis.com identitytoolkit.googleapis.com
   ```

   Some agents need more:

   | Agent | Also |
   | --- | --- |
   | Life | `cloudtasks`, `bigquery` for the warehouse, `vision` for reading school flyers, `fcm` for pushes to your phone |
   | PM | `cloudtasks`, `aiplatform`, `chat`, `bigquery` for client data |
   | Home | `bigquery`, and `cloudbilling` for the spending cap |

3. **Make the account the agent runs as,** and name it in the [installation file](deploy.md#the-installation-file):

   ```sh
   gcloud iam service-accounts create life-runtime --project=PROJECT
   ```

4. **Give that account its permissions** in its own project, and nowhere else:

   | Role | Life | PM | Home | Otto | Exchange |
   | --- | --- | --- | --- | --- | --- |
   | Editor (`roles/editor`) | ✓ | ✓ | ✓ | ✓ | |
   | Eventarc Event Receiver (`roles/eventarc.eventReceiver`) | ✓ | ✓ | ✓ | ✓ | |
   | Cloud Run Invoker (`roles/run.invoker`) | ✓ | ✓ | ✓ | ✓ | |
   | Cloud Datastore User (`roles/datastore.user`) | | | | | ✓ |

   ```sh
   gcloud projects add-iam-policy-binding PROJECT --role=roles/editor \
     --member=serviceAccount:life-runtime@PROJECT.iam.gserviceaccount.com
   ```

   Editor is broader than an agent needs. A shorter list hasn't been worked out and tested. It is one reason to keep every agent in a project of its own.

5. **For Life and PM, turn on Google sign-in,** or nobody can open their web apps. In the Firebase console, open **Authentication** > **Sign-in method**, add **Google** and save. Leave the other methods off.

You, the person deploying, need to own the projects. The Firebase CLI lets each function read the secrets it names.

## The exceptions

| For | Permission |
| --- | --- |
| Replacing an agent's Exchange key each month | The agent's account needs Secret Manager Secret Version Manager (`roles/secretmanager.secretVersionManager`) on that one secret: `RUPERT_LIFE_SWARM_KEY` for Life, `SWARM_API_KEY` for the others |
| The [weekly check](credentials.md#weekly-check-and-automatic-rotation) of old keys | The Exchange's account needs Secret Manager Viewer (`roles/secretmanager.viewer`) in each agent's project. It shows names and dates, not values |
| Reading [client data](../agents/pm/README.md#client-data-questions) | A separate read-only account. PM's account needs Service Account Token Creator (`roles/iam.serviceAccountTokenCreator`) on it |
| Home's [spending cap](../agents/home/README.md#spending-cap) | An account called `cost-cap` with Project Billing Manager (`roles/billing.projectManager`), Eventarc Event Receiver, Cloud Run Invoker and Logs Writer (`roles/logging.logWriter`) |
| The [Python worker](../agents/life/sandbox/deployment/README.md) | None at all. Its own setup makes the account |

Give a permission on one secret like this:

```sh
gcloud secrets add-iam-policy-binding SWARM_API_KEY --project=PROJECT \
  --role=roles/secretmanager.secretVersionManager \
  --member=serviceAccount:pm-runtime@PROJECT.iam.gserviceaccount.com
```

## Google sign-ins

PM reads your work mail and calendar, and Life your personal ones, through an OAuth client you make. Use one client for each account.

1. In a project of yours, turn on the **Gmail API** and the **Google Calendar API**, and for PM the **People API**.
2. Set up the consent screen. It asks [who the app is for](https://support.google.com/cloud/answer/15549945):
   - **Personal**, if it is offered: only the account that made the app can sign in, with no warning and no time limit. So do this step signed in to that account.
   - **Internal**, for a company account whose organization owns the project.
   - **External** otherwise. Publish it, because Google ends a sign-in to an app in testing after seven days. You'll see a warning that the app is unverified.
3. Create an OAuth client of type **Web application** with this redirect address:

   | For | Redirect address |
   | --- | --- |
   | PM | `http://localhost:4242/callback` |
   | Life | `http://localhost:4243/callback` |

4. Put the client's id and secret in the agent's `.env`, which Git ignores: `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET` in `agents/pm/.env`, `PERSONAL_GMAIL_CLIENT_ID` and `PERSONAL_GMAIL_CLIENT_SECRET` in `agents/life/.env`. [Store](credentials.md#store-a-key) them in Secret Manager too.
5. Sign in. Each command prints an address to open:

   ```sh
   (cd agents/pm/functions && npm run setup:oauth)
   (cd agents/life && npm run setup:personal-oauth -- --project your-life-project)
   ```

   Life's can only read. It saves the token in Secret Manager without showing it. [PM's page](../agents/pm/README.md#settings) says what its command needs first.

If Life also learns your writing voice, [store](credentials.md#store-a-key) copies of PM's three `GMAIL_*` values in Life's project.

## What is tied to Google

The agents that ship here run on Google Cloud, and nobody has run them anywhere else. To move one, you would replace these:

| Part | Google service |
| --- | --- |
| Code that runs on a request, a schedule or a database change | Cloud Functions, Cloud Scheduler, Pub/Sub, Eventarc |
| Data, and the web apps' live updates | Firestore, with its rules and indexes |
| Queued work, in Life and PM | Cloud Tasks |
| Keys | Secret Manager |
| Sign-in and the web apps' hosting | Firebase |
| Purchase history in Home, and optional data stores in Life and PM | BigQuery |
| Finding similar past replies, in PM | Vertex AI |

Life's and PM's mail and calendars are Google's too, and PM's chat runs in Google Chat.

These don't depend on it:

- **An agent of your own.** It sends the [Exchange](../agents/exchange/README.md#add-an-agent) a web request with its key, and can receive messages at any web address you register. It can run on any host, in any language. The Exchange itself runs on Google Cloud.
- **The model.** [Choose the provider](models.md#other-providers) through a lens, or call Anthropic directly.
- **[The house side](../surfaces/README.md)**, which runs on a Raspberry Pi and the tablets.
