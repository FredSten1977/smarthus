# Smarthus

Én app for Philips Hue og Plejd. Den kjører som en nettside du legger på hjemskjermen på telefonen.

## Slik henger det sammen

- **`web/`** er selve appen. Den publiseres med GitHub Pages.
- **`supabase/functions/smarthus/`** er en liten tjeneste i Supabase som snakker med Hue-skyen og Plejd-skyen. Appen snakker bare med denne.
- **`supabase/migrations/`** lager tabellen der innstillinger lagres. Passord og nøkler krypteres.

Appen er beskyttet med en egen appkode som du velger første gang.

## Plejd

Plejd har ikke et offentlig API. Tjenesten bruker samme vei som Plejd-appen bruker når du er borte: innlogging mot Plejd-skyen, og så sendes kommandoene via Plejd-gatewayen (GWY-01). Dette er funnet ut av prosjektet [ha-plejd-cloud](https://github.com/Voldsrud/ha-plejd-cloud) og er ikke offisielt støttet av Plejd, så det kan slutte å virke hvis Plejd endrer noe.

## Hue

Bruker det offisielle *Remote Hue API*. Det krever en app registrert på developers.meethue.com. Callback-adressen vises i appens innstillinger.

## Senere

Yale Doorman, Mitsubishi varmepumpe og Arlo kan legges til som egne filer ved siden av `hue.ts` og `plejd.ts`.
