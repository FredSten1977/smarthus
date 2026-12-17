# Smarthus

Én app for Philips Hue og Plejd. Den kjører som en nettside du legger på hjemskjermen på telefonen.

## Slik henger det sammen

- **`web/`** er selve appen (nettsiden).
- **`worker/`** er en liten tjeneste i Cloudflare (en *Worker*) som snakker med Hue-skyen og Plejd-skyen. Den samme Workeren serverer også appen, så alt ligger på én adresse: `https://smarthus.<ditt-navn>.workers.dev`. Tjenesten ligger under `/api`.
- Innstillinger lagres i Cloudflare **Workers KV** (navnerommet `smarthus-kv`). Passord og nøkler krypteres.
- Alt bruker bare Cloudflares gratisplan, og tjenesten settes aldri på pause.

## Utrulling

Cloudflare henter koden fra GitHub selv (*Workers Builds*, med i gratisplanen). Hver gang `main` endres, bygges og legges ny versjon ut automatisk. Oppsettet i Cloudflare er: Worker `smarthus`, rotmappe `worker`, deploy-kommando `npx wrangler deploy`.

Krypteringsnøkkelen lages automatisk første gang og ligger i KV-lageret. Ikke legg inn en `SMARTHUS_SECRET` senere, for da kan lagrede passord ikke leses.

## Plejd

Plejd har ikke et offentlig API. Tjenesten bruker samme vei som Plejd-appen bruker når du er borte: innlogging mot Plejd-skyen, og så sendes kommandoene via Plejd-gatewayen (GWY-01). Dette er funnet ut av prosjektet [ha-plejd-cloud](https://github.com/Voldsrud/ha-plejd-cloud) og er ikke offisielt støttet av Plejd, så det kan slutte å virke hvis Plejd endrer noe.

## Hue

Bruker det offisielle *Remote Hue API*. Det krever en app registrert på developers.meethue.com. Callback-adressen vises i appens innstillinger.

## Scener og talestyring

- **Mine scener** lagres i KV (nøkkelen `custom_scenes`) og kan blande Hue- og Plejd-lys. De lages og endres i appen.
- **Masterslider:** valgt scene (og sceneredigeringen) har en slider for hele scenen. Den skalerer alle lysene likt, så forholdet mellom dem beholdes, og det sterkeste lyset får verdien på slideren.
- **Lamper** er flere lys (pærer) samlet under ett navn, med egen masterslider. De er felles for alle brukere og lagres i KV (nøkkelen `lamps`). Et lys kan bare være i én lampe. Lamper lages fra «Lag lampe av flere lys» i et rom, og kan styres med navn fra Siri.
- **`/api/say`** tar imot en kommando på norsk (`{"text": "stue 30 prosent"}`) og svarer med ren tekst som Siri kan lese opp. Den forstår scenenavn, rom og lys med «på», «av», prosent, «lysere», «mørkere», «slå av alt» og «lagre scene <navn>». Tolkningen ligger i `worker/src/voice.ts`.
- Oppskrift på Siri-snarveien står i appens innstillinger.

## Senere

Yale Doorman, Mitsubishi varmepumpe og Arlo kan legges til som egne filer ved siden av `hue.ts` og `plejd.ts`.
