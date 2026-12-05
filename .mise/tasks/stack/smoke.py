#!/usr/bin/env -S uv run --script
# [MISE] description="End-to-end test of a deployed stack through its API (default: bonbon-dev)"
# /// script
# requires-python = ">=3.14"
# dependencies = ["boto3", "pycognito", "requests", "pillow"]
# ///
"""End-to-end test of a deployed stack. Usage: mise run stack:smoke [stack]

Creates three throwaway Cognito users (owner, member, outsider) and goes through the main flows
with real Textract: upload, duplicate, correction and report, household isolation, invite, join
and leave, and account deletion for all three. Deleting the accounts removes everything the run
created, also when a check fails. Finally checks that the dead-letter queues are empty and no
alarm fires. Run it after a deploy and before a demo.

pycognito does the SRP sign-in, the only flow the app client allows. A test run costs two
Textract calls.
"""

import io
import secrets
import sys
import time
from datetime import date

import boto3
import requests
from PIL import Image, ImageDraw, ImageFont
from pycognito import Cognito

REGION = "us-east-1"
STACK = sys.argv[1] if len(sys.argv) > 1 else "bonbon-dev"
STAGE = STACK.removeprefix("bonbon-")

idp = boto3.client("cognito-idp", region_name=REGION)
s3 = boto3.client("s3", region_name=REGION)
stack = boto3.client("cloudformation", region_name=REGION).describe_stacks(StackName=STACK)
outputs = {o["OutputKey"]: o["OutputValue"] for o in stack["Stacks"][0]["Outputs"]}
API, POOL, CLIENT = outputs["ApiUrl"], outputs["UserPoolId"], outputs["UserPoolClientId"]
BUCKET = f"bonbon-receipts-{STAGE}-{stack['Stacks'][0]['StackId'].split(':')[4]}"

results: list[tuple[str, bool]] = []


def check(name: str, ok: bool, detail: object = "") -> None:
    results.append((name, ok))
    print(
        ("PASS " if ok else "FAIL ") + name + (f"  [{detail}]" if detail != "" else ""), flush=True
    )


class User:
    def __init__(self, role: str) -> None:
        self.email = f"smoke-{role}-{secrets.token_hex(4)}@example.com"
        password = "Sm0ke!" + secrets.token_urlsafe(16)
        idp.admin_create_user(
            UserPoolId=POOL,
            Username=self.email,
            MessageAction="SUPPRESS",
            UserAttributes=[
                {"Name": "email", "Value": self.email},
                {"Name": "email_verified", "Value": "true"},
            ],
        )
        idp.admin_set_user_password(
            UserPoolId=POOL, Username=self.email, Password=password, Permanent=True
        )
        session = Cognito(POOL, CLIENT, username=self.email)
        session.authenticate(password=password)
        self.token: str = session.id_token
        self.deleted = False

    def call(self, method: str, path: str, body: object = None, token: str | None = None):
        for _ in range(3):  # retries only failures to connect, never a request that got an answer
            try:
                return requests.request(
                    method,
                    API + path,
                    json=body,
                    timeout=30,
                    headers={"Authorization": token or self.token},
                )
            except requests.exceptions.ConnectionError:
                time.sleep(2)
        raise RuntimeError(f"{API} unreachable")

    def delete_account(self) -> tuple[int, float | None]:
        """DELETE /users/me, then wait until the worker removed the Cognito user."""
        status = self.call("DELETE", "/users/me").status_code
        start = time.time()
        while time.time() - start < 120:
            try:
                idp.admin_get_user(UserPoolId=POOL, Username=self.email)
            except idp.exceptions.UserNotFoundException:
                self.deleted = True
                return status, time.time() - start
            time.sleep(1)
        return status, None


def receipt_jpeg(day: date) -> bytes:
    lines = [
        "MIGROS",
        "",
        f"{day:%d.%m.%Y}  18:42",
        "",
        "Artikel                    CHF",
        "Vollmilch                  1.85",
        "Bananen                    2.40",
        "Ruchbrot 500g              2.95",
        "Naturejoghurt              0.80",
        "Spaghetti 500g             1.60",
        "",
        "TOTAL                      9.60",
    ]
    font = ImageFont.load_default(size=30)
    image = Image.new("RGB", (640, 60 + 44 * len(lines)), "white")
    draw = ImageDraw.Draw(image)
    for i, line in enumerate(lines):
        draw.text((30, 30 + 44 * i), line, fill="black", font=font)
    buffer = io.BytesIO()
    image.save(buffer, "JPEG", quality=90)
    return buffer.getvalue()


def upload(user: User, household_id: str, data: bytes) -> str:
    response = user.call(
        "POST",
        f"/households/{household_id}/receipts",
        {"content_type": "image/jpeg", "size_bytes": len(data)},
    )
    response.raise_for_status()
    upload = response.json()
    requests.put(
        upload["upload_url"], data=data, headers=upload["upload_headers"], timeout=30
    ).raise_for_status()
    return upload["receipt_id"]


def wait_processed(user: User, household_id: str, receipt_id: str) -> tuple[dict, float]:
    """The first upload after the worker triggers were re-enabled can take about a minute."""
    start = time.time()
    while time.time() - start < 150:
        receipt = user.call("GET", f"/households/{household_id}/receipts/{receipt_id}").json()
        if receipt["status"] != "uploaded":
            return receipt, time.time() - start
        time.sleep(2)
    return {"status": "uploaded", "items": []}, time.time() - start


def household_files(household_id: str) -> list[str]:
    return [
        o["Key"]
        for prefix in ("households", "textract-results")
        for o in s3.list_objects_v2(Bucket=BUCKET, Prefix=f"{prefix}/{household_id}/").get(
            "Contents", []
        )
    ]


owner, member, outsider = User("owner"), User("member"), User("outsider")
try:
    response = owner.call("POST", "/households", {"name": "Smoke test"})
    check("create household", response.ok, response.status_code)
    household = response.json()["id"]

    image = receipt_jpeg(date.today())
    receipt_id = upload(owner, household, image)
    receipt, seconds = wait_processed(owner, household, receipt_id)
    check(
        "upload reaches done", receipt["status"] == "done", f"{receipt['status']}, {seconds:.0f} s"
    )
    print(
        f"     store={receipt.get('store')} date={receipt.get('purchase_date')} "
        f"total={receipt.get('total_rappen')} items={len(receipt['items'])}"
    )
    if receipt.get("image_url"):
        check("original image loads", requests.get(receipt["image_url"], timeout=30).ok)

    duplicate, seconds = wait_processed(owner, household, upload(owner, household, image))
    check("same file again is a duplicate", duplicate["status"] == "duplicate", duplicate["status"])

    if receipt["items"]:
        fields = ("position", "name", "quantity", "unit_price_rappen", "amount_rappen", "category")
        items = [{k: item[k] for k in fields} for item in receipt["items"]]
        categories = owner.call("GET", "/categories").json()["categories"]
        items[0]["category"] = next(c for c in categories if c != items[0]["category"])
        response = owner.call(
            "PATCH",
            f"/households/{household}/receipts/{receipt_id}",
            {"items": items, "total_rappen": 960},
        )
        check("correction saved", response.ok, response.status_code)
        month = (receipt["purchase_date"] or date.today().isoformat())[:7]
        report = owner.call("GET", f"/households/{household}/reports/monthly?month={month}").json()
        by_category = {c["category"]: c["total_rappen"] for c in report["by_category"]}
        check(
            "report shows the correction",
            report["total_rappen"] == 960
            and by_category.get(items[0]["category"], 0) >= items[0]["amount_rappen"],
            f"total {report['total_rappen']}, {by_category}",
        )

    check(
        "outsider gets 404 on the household",
        outsider.call("GET", f"/households/{household}").status_code == 404,
    )
    check(
        "outsider gets 404 on the receipt",
        outsider.call("GET", f"/households/{household}/receipts/{receipt_id}").status_code == 404,
    )
    tampered = owner.token[:-4] + ("AAAA" if not owner.token.endswith("AAAA") else "BBBB")
    check(
        "tampered token rejected",
        owner.call("GET", "/households", token=tampered).status_code in (401, 403),
    )

    code = owner.call("POST", f"/households/{household}/invites").json()["code"]
    check(
        "member joins with the invite", member.call("POST", "/households/join", {"code": code}).ok
    )
    members = owner.call("GET", f"/households/{household}/members").json()["members"]
    check("household has two members", len(members) == 2, len(members))
    check(
        "member sees the receipt",
        member.call("GET", f"/households/{household}/receipts/{receipt_id}").ok,
    )
    check(
        "member leaves",
        member.call("DELETE", f"/households/{household}/members/me").status_code == 204,
    )
    check("left member gets 404", member.call("GET", f"/households/{household}").status_code == 404)

    status, seconds = member.delete_account()
    check(
        "delete account without household",
        status == 202 and seconds is not None,
        f"{status}, {seconds:.0f} s" if seconds is not None else f"{status}, timeout",
    )
    status = owner.call("DELETE", "/users/me").status_code
    check("owner locked out right away", owner.call("GET", "/households").status_code in (401, 403))
    _, seconds = owner.delete_account()  # repeating the request is safe
    check(
        "delete sole owner",
        status == 202 and seconds is not None,
        f"{status}, {seconds:.0f} s" if seconds is not None else f"{status}, timeout",
    )
    check("household files gone from S3", household_files(household) == [])
finally:
    for user in (owner, member, outsider):
        if not user.deleted:
            status, seconds = user.delete_account()
            if seconds is None:
                idp.admin_delete_user(UserPoolId=POOL, Username=user.email)
                print(f"     {user.email}: deletion worker too slow, Cognito user removed directly")
    check("outsider account deleted", outsider.deleted)

sqs = boto3.client("sqs", region_name=REGION)
for url in sqs.list_queues(QueueNamePrefix="bonbon-").get("QueueUrls", []):
    if url.endswith(f"-dlq-{STAGE}"):
        depth = sqs.get_queue_attributes(
            QueueUrl=url, AttributeNames=["ApproximateNumberOfMessages"]
        )
        count = depth["Attributes"]["ApproximateNumberOfMessages"]
        check(f"{url.rsplit('/', 1)[1]} empty", count == "0", count)
alarms = boto3.client("cloudwatch", region_name=REGION).describe_alarms(AlarmNamePrefix="bonbon-")
for alarm in alarms["MetricAlarms"]:
    if alarm["AlarmName"].endswith(f"-{STAGE}"):
        check(
            f"alarm {alarm['AlarmName']} not firing",
            alarm["StateValue"] != "ALARM",
            alarm["StateValue"],
        )

failed = [name for name, ok in results if not ok]
print(
    f"\n{len(results) - len(failed)}/{len(results)} passed"
    + (f", failed: {failed}" if failed else "")
)
sys.exit(1 if failed else 0)
