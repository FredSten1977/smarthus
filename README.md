# Smarthus

Én app for Philips Hue og Plejd. Den kjører som en nettside du legger på hjemskjermen på telefonen.

## Slik henger det sammen

- **`web/`** er selve appen (nettsiden).
- **`worker/`** er en liten tjeneste i Cloudflare (en *Worker*) som snakker med Hue-skyen og Plejd-skyen. Den samme Workeren serverer også appen, så alt ligger på én adresse: `https://smarthus.<ditt-navn>.workers.dev`. Tjenesten ligger under `/api`.
- Innstillinger lagres i Cloudflare **Workers KV** (navnerommet `smarthus-kv`). Passord og nøkler krypteres med en nøkkel som bare finnes i Cloudflare.
- Alt bruker bare Cloudflares gratisplan, og tjenesten settes aldri på pause.

## Utrulling

Hver gang `main` endres, legger GitHub Actions (`.github/workflows/deploy.yml`) ut ny versjon på Cloudflare. Første gang lages også krypteringsnøkkelen `SMARTHUS_SECRET` automatisk.

Det eneste som trengs er en API-nøkkel fra Cloudflare, lagret som hemmelighet i GitHub:

1. Gå til Cloudflare: *My Profile → API Tokens → Create Token*, og velg malen **Edit Cloudflare Workers**. Velg kontoen din under *Account Resources* og trykk *Continue to summary → Create Token*. Kopier nøkkelen.
2. Gå til GitHub-repoet: *Settings → Secrets and variables → Actions → New repository secret*. Navn: `CLOUDFLARE_API_TOKEN`, verdi: nøkkelen. Lagre.
3. Gå til *Actions → Utrulling til Cloudflare → Run workflow*.

Appen er beskyttet med en egen appkode som du velger første gang.

## Plejd

Plejd har ikke et offentlig API. Tjenesten bruker samme vei som Plejd-appen bruker når du er borte: innlogging mot Plejd-skyen, og så sendes kommandoene via Plejd-gatewayen (GWY-01). Dette er funnet ut av prosjektet [ha-plejd-cloud](https://github.com/Voldsrud/ha-plejd-cloud) og er ikke offisielt støttet av Plejd, så det kan slutte å virke hvis Plejd endrer noe.

## Hue

Bruker det offisielle *Remote Hue API*. Det krever en app registrert på developers.meethue.com. Callback-adressen vises i appens innstillinger.

## Senere

Yale Doorman, Mitsubishi varmepumpe og Arlo kan legges til som egne filer ved siden av `hue.ts` og `plejd.ts`.
