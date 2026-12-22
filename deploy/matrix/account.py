"""Makes your Matrix account (@owner) and leaves its access token where only Yapiba reads it.
If the account is already there, signs in to it instead. Prints neither password nor token."""

import getpass
import hashlib
import hmac
import json
import os
import sys
import urllib.error
import urllib.request

import yaml

BASE = "http://localhost:8008"
TOKEN = "/secrets/token"


def call(path, body=None):
    request = urllib.request.Request(
        BASE + path,
        data=None if body is None else json.dumps(body).encode(),
        headers={"content-type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


password = getpass.getpass("Password for @owner: ")
if len(password) < 10:
    sys.exit("Use at least 10 characters. Run setup.sh again.")
if getpass.getpass("The same again: ") != password:
    sys.exit("Those differ. Run setup.sh again.")

with open("/data/homeserver.yaml") as f:
    secret = yaml.safe_load(f)["registration_shared_secret"]

nonce = call("/_synapse/admin/v1/register")["nonce"]
mac = hmac.new(
    secret.encode(),
    b"\0".join([nonce.encode(), b"owner", password.encode(), b"notadmin"]),
    hashlib.sha1,
).hexdigest()
try:
    made = call(
        "/_synapse/admin/v1/register",
        {"nonce": nonce, "username": "owner", "password": password, "admin": False, "mac": mac},
    )
except urllib.error.HTTPError as error:
    if json.load(error).get("errcode") != "M_USER_IN_USE":
        sys.exit("Synapse would not make the account.")
    try:
        made = call(
            "/_matrix/client/v3/login",
            {
                "type": "m.login.password",
                "identifier": {"type": "m.id.user", "user": "owner"},
                "password": password,
                "initial_device_display_name": "Yapiba",
            },
        )
    except urllib.error.HTTPError:
        sys.exit("That is not the account's password.")

with open(os.open(TOKEN, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
    f.write(made["access_token"])
os.chown(TOKEN, 1000, 1000)
os.chmod(TOKEN, 0o400)
print("Done.")
