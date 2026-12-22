# Android app

A small app that shows your own Yapiba in a web view. There is no store download: you build it
and install it yourself. Steps are in [android/README.md](../android/README.md).

Your Yapiba needs an `https` address ([DEPLOYMENT.md](DEPLOYMENT.md#from-another-device)).

Notifications with the app closed go through [UnifiedPush](https://unifiedpush.org), so the phone
also needs a distributor such as ntfy. See [NOTIFICATIONS.md](NOTIFICATIONS.md).

**Status:** tried in an emulator, not on a real phone.

Google does not allow sign-in inside a web view. Sign in with a password or another provider, and
connect Google Contacts from a browser.
