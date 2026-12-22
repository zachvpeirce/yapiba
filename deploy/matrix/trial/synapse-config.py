"""Turns the generated homeserver.yaml into the trial's: private, no federation, the two
appservices. Runs inside the Synapse image, from setup.sh."""

import secrets

import yaml

path = "/data/homeserver.yaml"
with open(path) as f:
    config = yaml.safe_load(f)

config.update(
    {
        "public_baseurl": "http://localhost:8008/",
        "listeners": [
            {
                "port": 8008,
                "type": "http",
                "tls": False,
                "bind_addresses": ["0.0.0.0"],
                "resources": [{"names": ["client"], "compress": False}],
            }
        ],
        # No federation: no listener for it, and no other server is allowed.
        "federation_domain_whitelist": [],
        "trusted_key_servers": [],
        "enable_registration": False,
        "report_stats": False,
        # The bridge is set up without encryption, so keep Element from turning it on.
        "encryption_enabled_by_default_for_room_type": "off",
        "serve_server_wellknown": False,
        "extra_well_known_client_content": {
            "io.element.e2ee": {"default": False, "force_disable": True}
        },
        "app_service_config_files": [
            "/data/whatsapp-registration.yaml",
            "/data/doublepuppet.yaml",
        ],
    }
)

with open(path, "w") as f:
    yaml.safe_dump(config, f)

# Lets the bridge act as you, so what you send from your phone shows as yours.
with open("/data/doublepuppet.yaml", "w") as f:
    yaml.safe_dump(
        {
            "id": "doublepuppet",
            "url": None,
            "as_token": secrets.token_hex(32),
            "hs_token": secrets.token_hex(32),
            "sender_localpart": secrets.token_hex(16),
            "rate_limited": False,
            "namespaces": {
                "users": [{"regex": r"@.*:trial\.localhost", "exclusive": False}]
            },
        },
        f,
    )
