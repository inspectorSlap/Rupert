"""Runs weekly_needs.py in Google Cloud, for the day of the next shop (`groceryDay/next`), and keeps what it found
(`groceryFindings/{day}`), which is what asks Rupert for a plan. Only reading and writing are here; the working out is all in
weekly_needs.py, the same file that runs by hand."""
import os
from datetime import date, datetime, timezone

from firebase_admin import firestore, initialize_app
from firebase_functions import firestore_fn, logger, options
from google.cloud import bigquery

import weekly_needs

if os.environ.get("RUPERT_RUNTIME_ACCOUNT"):
    options.set_global_options(service_account=os.environ["RUPERT_RUNTIME_ACCOUNT"])

initialize_app()


@firestore_fn.on_document_written(document="groceryDay/next", region="us-central1", memory=options.MemoryOption.MB_512, timeout_sec=120, max_instances=1)
def weeklyNeeds(event):
    after = event.data.after
    if after is None or not after.exists:
        return
    raw = [dict(r) for r in bigquery.Client(project=weekly_needs.PROJECT).query_and_wait(weekly_needs.QUERY)]
    # From an old copy the script would suggest what has just been bought. The last plan stays, and the failure is logged.
    if not raw or weekly_needs.stale(raw, datetime.now(timezone.utc)):
        raise RuntimeError("home.purchases is empty or old; the nightly copy may have stopped")
    found = weekly_needs.findings(weekly_needs.parse(raw), date.fromisoformat(after.get("day")))
    firestore.client().collection("groceryFindings").document(found["day"]).set({**found, "askedAt": firestore.SERVER_TIMESTAMP})
    logger.info("weekly needs", day=found["day"], products=len(found["products"]), last_order=found["last_order"])
