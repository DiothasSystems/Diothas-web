---
name: AisleFox
subtitle: One list. One pass. No backtracking.
status: IN DEVELOPMENT
tags: ANDROID · iOS · WEB
icon: icon.png
monogram: A
variant: gold
order: 9
summary: >
  A grocery list that sorts itself into the order you walk the store, so a trip
  is one pass with no doubling back. The family shares one list, and it learns
  each store's layout.
draft: false
---

A grocery list is usually written in the order things were remembered, which is about the worst order to shop in. AisleFox puts the list in the order you walk the store, so the trip is one pass with no doubling back for the thing you missed. The family shares one list, so whoever is at the store can pick up everyone's items. This page is about how it is being built.

![A fox in brass goggles pushes a full cart through a glass-roofed market hall beside a machine labelled Optimize List Order, which turns a scribbled grocery list into a route through pantry, bread, produce, meat, dairy and frozen to the checkout.](aislefox-machine.webp "The AisleFox, in the Workshop's idiom: a list goes in the way it was remembered and comes out the way the store is walked.")

## How it is being built

The sorting is the product. Everything else exists to get items into the list quickly and out of the way once they are in the cart.

- **Sorted the way a store is laid out.** Each item is filed into one of 15 store sections as it is added, and the list follows grocery best practice: shelf-stable things first, crushables like bread and eggs later, and the cold chain (dairy, meat, frozen) last. Most stores are laid out the same way, so it works in any of them with no setup.
- **Three tabs, one trip.** List, Shop and History. At the store, tapping an item crosses it off and drops it out of the way, Undo brings it back, and finishing the trip saves it. A past trip can be put back on the list in one tap, which makes the weekly staples a matter of seconds.
- **Type it or say it.** Items go in by keyboard or microphone, in any order, and an item already on the list is flagged, not added twice.
- **It learns the store.** With location allowed, AisleFox recognizes the store and follows that store's own walk. The position is used for the lookup only and is not stored. When signed-in shoppers finish a trip, the order they crossed things off teaches the layout, recorded under a random id and never a name or an email.
- **No account needed to start.** The list works on the phone alone. A free account adds the web, other devices and sharing, and signing in takes a 6-digit code sent by email, with no password to forget.
- **One list for the household.** Up to eight people share a list, live, and History shows who crossed off what. Shared history is kept for 30 days and then deleted.
- **Free for everyone.** There are no plans and no subscriptions. One small banner sits at the bottom of the mobile app, and the web app has no ads.

**The roadmap.**

- **v1.0**, Android release on Google Play
- **v1.0**, iOS release on the App Store
- **later**, recipe import: photograph a recipe or paste a link, and its ingredients go on the list
- **later**, pantry check: photograph the fridge or pantry, and AisleFox suggests the staples that are running low

## Where it stands

In development. The web app and the Android app come first, with the App Store release to follow. More at [aislefox.com](https://aislefox.com).
