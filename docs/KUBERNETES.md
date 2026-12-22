# Running Yapiba on Kubernetes

Yapiba, Postgres, a private Matrix server and the WhatsApp bridge in one namespace. The manifests
are in [docs/kubernetes](kubernetes/). Tried on a k3s cluster with made-up data and no WhatsApp
account linked, with password sign-in and with Authentik.

**Matrix support is experimental**, and **Yapiba is not affiliated with or endorsed by any
network, Matrix or the bridge authors.** You connect your own account under the network's terms.

## Rules that matter

- **One replica of Yapiba, always.** Two could send a message twice. The Deployment uses
  `Recreate`. Do not add an autoscaler.
- **No Ingress for Synapse or the bridge.** Only Yapiba is reached from outside.
- The volumes hold your messages and your WhatsApp session. Back them up and keep them private.

## What you need

- A cluster with a default StorageClass and an ingress controller.
- A name and a TLS certificate for it (cert-manager or your own). Plain http only works on
  `localhost`.
- A registry your cluster can pull from. There are no published images yet.

## Build the image

From the root of the repository, for your nodes' architecture:

```bash
docker build --platform linux/amd64 -t registry.example.com/yapiba:latest .
docker push registry.example.com/yapiba:latest
```

## Edit

- `kustomization.yaml`: your image.
- `yapiba.yaml`: `BETTER_AUTH_URL` and `ORIGIN`, both your https address.
- `ingress.yaml`: your name and the TLS secret. Add an ingress class or annotations if your
  controller needs them.
- `postgres.yaml`: leave it out to use your own Postgres, and set `DATABASE_URL`.

## Install

```bash
kubectl create namespace yapiba
kubectl -n yapiba create secret generic yapiba \
  --from-literal=POSTGRES_PASSWORD="$(openssl rand -hex 24)" \
  --from-literal=BETTER_AUTH_SECRET="$(openssl rand -hex 32)"
kubectl -n yapiba create configmap matrix-scripts \
  --from-file=deploy/matrix/synapse-config.py \
  --from-file=deploy/matrix/bridge-config.sh \
  --from-file=deploy/matrix/account.py
kubectl -n yapiba apply -k docs/kubernetes
kubectl -n yapiba rollout status statefulset/matrix
```

Keep `BETTER_AUTH_SECRET`: it signs sign-ins and encrypts stored tokens.

## Your Matrix account

Pick a password of at least 10 characters, then:

```bash
kubectl -n yapiba exec -it matrix-0 -c synapse -- python /yapiba/account.py
kubectl -n yapiba create secret generic yapiba-matrix \
  --from-literal=token="$(kubectl -n yapiba exec matrix-0 -c synapse -- cat /secrets/token)" \
  --from-literal=provisioning="$(kubectl -n yapiba exec matrix-0 -c synapse -- cat /secrets/provisioning)"
kubectl -n yapiba rollout restart deployment/yapiba
```

## Sign in

Open your address. The page asks for a setup code:

```bash
kubectl -n yapiba logs deploy/yapiba
```

To link WhatsApp, go to **Settings → Channels** and, under **Matrix**, press **Sign in to
networks**. Chats can take a few minutes to appear.

## Single sign-on

Create a confidential client at your provider with the redirect address
`https://yapiba.example.com/api/auth/callback/oidc`. In `yapiba.yaml`, set `OIDC_ISSUER` and
`OWNER_EMAIL`. Then:

```bash
kubectl -n yapiba create secret generic yapiba-oidc \
  --from-literal=OIDC_CLIENT_ID=... --from-literal=OIDC_CLIENT_SECRET=...
kubectl -n yapiba apply -k docs/kubernetes
kubectl -n yapiba rollout restart deployment/yapiba
```

With Authentik, the issuer is `https://<your-authentik>/application/o/<application-slug>/`. Yapiba
signs in by itself: do not also put a forward-auth proxy in front, which would block the Android
app and agents.

## Sending

Off until you turn it on in two places. Add `YAP_ALLOW_SEND: '1'` to the ConfigMap in
`yapiba.yaml`, apply and restart. Then switch on **Allow sending messages** in **Settings →
Channels**.

## Upgrading

Build and push a new image tag, set it in `kustomization.yaml`, and apply. The old pod stops
before the new one starts.

## Removing it

Log the bridge out first: **Settings → Channels**, then **Sign in to networks** under **Matrix**.
Then `kubectl delete namespace yapiba`. This deletes your data.
