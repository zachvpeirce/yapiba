# Android app

A small app that shows your own Yapiba in a web view. There is no store download: you build it
and install it yourself. Steps are in [android/README.md](../android/README.md).

Your Yapiba needs an `https` address ([DEPLOYMENT.md](DEPLOYMENT.md#from-another-device)).

Notifications with the app closed go through [UnifiedPush](https://unifiedpush.org). On a phone with
Google Play services the app can receive them through Google by itself. A distributor app such as
ntfy works too, and is needed on a phone without Google. Where there are both, you choose. Google
sees that a notification came and when, not what it says. See [NOTIFICATIONS.md](NOTIFICATIONS.md).

**Status:** tried in an emulator, not on a real phone.

Google does not allow sign-in inside a web view. Sign in with a password or another provider, and
connect Google Contacts from a browser.
