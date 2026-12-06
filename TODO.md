# TODO

One maintainer, one list. Add a line when work is found, delete it when it lands.

## Launch gates and dated tasks
- Enable `REDIS_BACKUP_OFFHOST_ENABLED=true` once the privacy storage location notice covers the off-host S3/OCI bucket (entry 326); the local Redis backup timer runs since 2026-12-04.
- Before Paddle billing goes on (entries 262 and 285): run one sandbox purchase of a package and one of a subscription end to end (account, the thirteen `PADDLE_` variables with the nine price ids, notification destination to `/api/billing/webhook` for subscription, transaction and adjustment events, CSP if one is added for `cdn.paddle.com` and checkout frames), then a refund of the package; check the webhook edge bucket (entry 277), whether an adjustment can arrive before its payment, whether the clock log stays silent, what the first hourly `[billing] reconcile` run reports against the sandbox lists, what `transaction.completed` carries in `details.totals.total` and `custom_data`, where `currentPeriodEnd` sits after a renewal and `subscriptions.update` of a switch (entry 285), and that `[billing] portal session failed` logs no authorization header or key.
- After the first weekly production probe (Sunday 17:41 UTC, `.github/workflows/production-probe.yml`), build `bench/production/baseline.json` from its report with `--baseline-from-report`; until then every probe run is a bootstrap run (entry 516).
- Turn billing on (the thirteen `PADDLE_` variables) on or after 2026-12-13, when the terms published on 2026-11-13 take effect; until then the pricing page shows the package and the subscription as coming soon.

## Conversions and quality
- Drop `scripts/install-libraw-he.sh` and the `librawhe` stage when the distribution's LibRaw (0.23 or later) reads Nikon HE/HE* NEF (entry 195).
- Read the `TTE15F1578t00` display font of `govdocs1-000346.pdf` (232 heading glyphs) when a permissively licensed face matches its 261 BankGothic-style advances (entry 537).
- Compress PNG rows run at 1.20 (photographs) to 2.47 of the reference's speed since entry 276 (and Heckbert `PaletteInverseCmap` + lazy `32x32x32` `KdTree3` grid in entry 315), at 19.1% below its bytes and 1.1% above oxipng's; evaluate oxipng `-o1 -f 6 --zc 12` (0.6% byte gain) if `wm-deep-dart.png` and `clic-schicka-307.png` move above 0.9.
- Check the Sketch and sK1 reader (entry 523) against a drawing saved by the editor itself: no program that reads the formats ran, so the cone gradient, the top row of a picture, `orientation` 1 of an sK1 page, the pages side by side and CMYK JPEG pictures rest on the behaviour specification and on Qt's published saturation bar alone; draw the cone of an EMF and a WMF as a picture, since its wedges show moire in the office suite.
- Open the DWG files that entry 471 writes (convert `cad-floorplan.dxf`, `cad-text-fonts.dxf` and `dwg-example-2018.dwg` of the benchmark corpus) in a DWG viewer from the CAD vendors on Windows and in a second open reader (libopencad, MIT, reads release 2000) and note which open without a repair prompt; the run that wrote entry 471 had no reader besides LibreDWG's own and ezdxf, and the build of libopencad was refused.
- Add a corpus of real bordered tables with human transcriptions (entry 394 measured the cell rule on 16 drawn tables and three real scans only).
- Save the reference measurements of the office rows on 26.8 from a nightly run on the runner (the pull request job measures them live, about 5 minutes for `document`, `data` and `cad`; entry 452), and move the nightly shards of `document`, `data` and `cad` off 24.2 once nothing reads their rows in `bench/baseline.json`.
- Close the AVIF speed gap of `wm-deep-dart.png` (entry 469, 0.94 to 0.97 on CI): about 2.2 ms of sandbox chain and input handoff against the reference's bare `avifenc`; revisit when the sandbox chain is restructured or libavif reads PNG on several threads.
- PDF to DOCX of `govdocs1-000208` page 31 has 1 residual line pair where flow tick `0 0` overlaps framed `0` (Cerium flow drift on p. 31, p. 57 captions, and `govdocs1-000152` p. 62 caption-legend join closed in entry 536; `govdocs1-004880` remains a Liberation Mono row-pitch metric artifact).
- `govdocs1-004487` still prints in 6 to 11 s against 2.7 s without frames (entry 525): its 1,575 turned baselines stay one frame each, since a frame cannot hold lines that overlap (a table of vertical-text cells would need the rotated page's rows and merges).
- PDF to DOCX stacked-equation frames have external font/metric residuals under Liberation Sans (`govdocs1-004679` p. 2/12: 60/18 pairs, `002384` p. 21: 85 pairs, `000208` p. 75: 7 pairs after `<3`-row framing and `maxRightPt` width scaling in entry 536): multi-row tall delimiter glyphs (`⎜`, `∣`) exceed 6-point vertical advances without a metric-compatible Computer Modern math face in the writer.
- PDF to DOCX of `govdocs1-003702` has 7 line-overlap pairs left across pages 43, 44, and 46 (down from 24; pages 5, 9, 11, 13, 14, 15, 21, 23, 27, 36, 53, and 63 are at 0 pairs in entry 536) on 65 pages vs source 64 (`Copy this card` on page 6 spills onto page 7).
- Check the Group 3X pictures (opcode 0x0003) and the bare Group 4 pictures (0x0009) of W2D on a real file (entry 530): none of the 114 DWF files read holds one, so Group 3X is read from the WHIP description with an assumed polarity (black runs are 1 bits) and tested with rasters written by the test's own encoder. Look for a WHIP stream of release 0.3x to 0.5x with a bitonal scan.
- AutoCAD 2004 and 2010 DWG of a drawing with entity records only (`cad-openscad-export.dxf`) are refused because the pinned LibreDWG writer gives a file its reader cannot read back (entry 522): retry at each LibreDWG pin bump (the evidence test in `tests/cad-dwg-writer.test.ts` fails when it writes the file whole).
- The Word pictures of dense shape rows (entry 520) and the pictures stacked among shapes (entry 521) were checked in LibreOffice and Inkscape only: open a few of them in Word.

## Operations and security
- Revoke the GitHub token that the production host's `ubuntu` user had stored for ghcr.io (removed from `~/.docker/config.json` on 2026-11-22; the deploy runner logs in per job since entry 389), if it is a long-lived personal token.
- Before each deploy, check the LibreOffice version in trixie-backports and the LibreOffice security advisories, and raise the three pins of `Dockerfile.worker` together (entry 383: no `trixie-security` stream; backports keeps one version, so a newer 26.8.x stops the image build; the nightly `libreoffice-backports` job checks `amd64` and `arm64`, entry 396).
- Turn on `UNVERIFIED_ACCOUNT_PURGE_ENABLED` on or after 2026-12-20 (30 days after the privacy text naming it was published), first with `UNVERIFIED_ACCOUNT_PURGE_DRY_RUN=true` (the default) for one pass, check the counts in the worker log, then set it to `false` (entry 364).
- Confirm the Paddle checkout script under the nonce policy (entry 370) in the first sandbox purchase.
- Pick a free package name before publishing the SDKs (PyPI `easyconvert` belongs to another project; npm `@easyconvert/sdk` is unpublished) and add install lines to their READMEs.
- Watch `auth_mail_budget level=warn` (350 mails/day; verification stops at 400, resets at 480, entry 288) and move auth mail to a dedicated provider before sign-ups reach the cap, raising `AUTH_MAIL_DAILY_WARN`, `AUTH_MAIL_DAILY_VERIFY_CAP` and `AUTH_MAIL_DAILY_HARD_CAP` via `.env` (entry 326).
- Remove the host-setting lines (`EASYCONVERT_SCRATCH_DIR`, `EASYCONVERT_EGRESS_SUBNET`, `EASYCONVERT_EGRESS_GATEWAY`, `EASYCONVERT_METRICS_HOST`, and `EASYCONVERT_TRUSTED_PROXIES` or `EASYCONVERT_WEB_PORT` if present) from the `EASYCONVERT_ENV` deploy secret (entries 532 and 534 drop them at deploy and log each line number; stage entry 534 on the host before the next deploy). A secret change needs QA approval.
- Decide whether to remove `python3-dev` from the Lima VM `default` (installed 2026-12-04 by the Sketch reader work to try a package build that turned out unrelated; removal may pull other packages with it).

## Approved backlog (QA 2026-11-12: every Later and Waiting item is approved)
- Engine choice, second step (entry 267): install a second engine version when a pair needs it, expose `default` and `latest` flags in `GET /api/formats`, show per-node engine and version in the graph view, and probe engine versions at worker startup.
- Presets and watched sources.
- Additional UI locales beyond `en` and `ko`, and dedicated PDF sign and content-redaction engines.
- Evaluation-size sample sets: 30+ video, 30+ RAW from 10 makers, 40+ audio, 60+ PDF stress files.
- Learned OCR layout tier: pick a permissively licensed layout model and record its model and data provenance.
- Rare samples: DWG before R13, WP Greek accented letters, Word Wingdings check boxes.
- Run the first event credit campaign on or after 2026-12-13 (terms version naming event credits takes effect).
