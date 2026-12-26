# Half-price from Toronto

A website that checks round-trip fares from Toronto every six hours and flags any that cost less than half the route's average. GitHub runs the scans, hosts the site and sends the alerts, all on its free tier.

## Set up

1. Put these files on the `main` branch of a **public** GitHub repository. Free GitHub Pages needs it to be public.
2. Join [Travelpayouts](https://www.travelpayouts.com/), connect the Aviasales program and copy your API token. In the repository, open **Settings > Secrets and variables > Actions** and add it as `TRAVELPAYOUTS_TOKEN`.
3. In **Settings > Pages**, set **Source** to **GitHub Actions**.
4. In **Actions**, open **Scan fares and publish** and choose **Run workflow**. The site's address appears on the finished run.

## Alerts

Each new deal opens a GitHub issue that mentions you, and GitHub emails you about it according to your notification settings. A route alerts again after 7 days, or sooner if its fare drops another 10%.

## Rules

Everything is in `config.json`: minimum days per region, `dealBelow` (0.5 is half), destinations, and how far away a departure can be (`minWeeksAhead` 1 to `maxWeeksAhead` 30). `maxDays` (60) is the longest trip considered.

The average is taken over the cheapest qualifying fare for each departure day, recorded over 90 days. That runs lower than an average of every ticket sold, so the half-price test is on the strict side.

## Calendar

Each city shows prices by departure day, then by return day for the departure you chose. Prices exist only for date pairs people searched recently, and each is kept for 7 days (`calendarDays`). The other days link to a live Google Flights search. These files are published with the site but not kept in git.

Trips are either one round-trip ticket or two one-way tickets added together, which gives many more return days. Two-ticket trips are labelled, can be deals, and are left out of the averages.

## Preferences

Flights are ranked: direct on a preferred airline, other direct flights, preferred airlines with stops, then the rest. Nothing is hidden, and each route's cheapest fare is always listed. Change `preferredAirlines` in `config.json` to pick others. A ticket counts as preferred only if every airline named on it is.

## Run it locally

`npm test` runs the tests. `npm run preview` writes a version with invented prices to `preview/`; serve that folder to view it. `TRAVELPAYOUTS_TOKEN=... npm run scan` does a real scan.
