# RobotWorks CAD Review

An experimental **local desktop CAD review and editing app**. Inspect native STEP components, organize visibility, measure geometry, sketch and pull individual printed solids, and share only the current selection with an authorized local client. View separate validated CAD revisions and export native STEP. The application contains no model inference, AI login, voice capture, engineering prompt editor, or agent runner.

## Start on Windows

Requirements: Node.js 22+, Python 3.12, Chrome or Edge, and the Python packages in requirements.txt. No Node packages are needed. No API credentials or network services are required to use the viewer.

Open PowerShell in this source directory:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:ROBOTWORKS_PYTHON = (Resolve-Path .\.venv\Scripts\python.exe).Path
.\.venv\Scripts\python.exe make_demo.py
node launcher.mjs
```

The optional original synthetic fixture is generated locally from code. If the dedicated window does not open, use http://127.0.0.1:4387/ in a local browser. For foreground startup, use `node server.mjs`, then open the URL; Ctrl+C stops that server. Set `PORT` to another unused loopback port if a different workspace is already running. The launcher honors `ROBOTWORKS_BROWSER`, `ROBOTWORKS_PYTHON`, and optional `ROBOTWORKS_PYDEPS`. Do not expose the local server externally.

### Optional native Windows application

On 64-bit Windows with .NET Framework and the Microsoft Edge WebView2 Runtime installed, build the native host after generating/importing a model:

```powershell
.\build-desktop.ps1
.\RobotWorks.exe
```

The build downloads Microsoft's pinned WebView2 SDK into an ignored local cache if necessary. An existing SDK may be supplied with `-SdkRoot`. No executable or third-party DLL is bundled in Git. The native host opens the same local viewer in a Windows window with its own icon and starts the Node server without a command prompt; it reuses the same workspace server and refuses mismatched workspace responses. Set `PORT` for a separate workspace and `ROBOTWORKS_PYTHON` for the local Python environment. Pin the generated executable to the Windows taskbar if desired. The browser-based launcher remains available.

## Import your own local models

Export each B-rep component as a STEP file in **millimetres and common assembly coordinates**. This is a component collection import, not automatic segmentation of one arbitrary assembly STEP. Create a local source folder with `manifest.json` and `parts/<component_id>.step`. For example:

```json
{
  "P01_base": {"role":"fixed","color":"graphite","printed":true,"stock":false,"provisional":true},
  "H01_motor": {"role":"fixed","color":"motor","printed":false,"stock":true,"provisional":true}
}
```

The explicit `printed` flag is authoritative. The import copies only declared STEP parts and metadata, checks native validity, builds an assembly and generates its display mesh. It never overwrites an existing seed. Use user-owned/authorized data only. Colors: graphite, dark, steel, motor, brass, rubber, white; color does not establish material.

```powershell
.\.venv\Scripts\python.exe import_model.py MyAssembly .\my-local-input
```

Restart the local server to discover newly imported seeds. Use a **new ID** for a changed baseline.

## View and select

- Drag to orbit; right/middle or Shift drag to pan; wheel zoom. Fit / Front / Top / Iso. Click a visible part for a brief local description and its stable native component ID.
- Browse the collapsible left assembly browser (arrow next to the viewport title): printed category first, hardware grouped by named type, uncertain types in Other hardware. Group arrows, tri-state visibility checkboxes, individual visibility eye icons, isolate, and an independent printed-only filter. Individually hidden printed components sort first, preserving source order within each bucket.
- **H** hides the selected component. **Shift+H** restores the latest eligible individually hidden component (H or row Hide). This does not undo group/isolate hides or override the printed-only filter; filtered hardware is skipped. The individual hide stack resets on Show all, isolation, model/revision change, and page reload.
- **Section** clips visible geometry and picking through a movable X/Y/Z plane; cut surfaces remain open. **Explode** offsets components for inspection and restores original transforms on Reset.
- **Measure** normally snaps to nearby visible mesh creases. Hold Shift on an eligible complete native cylindrical hole rim for the diameter; alternatively, click a start point and hold Shift to constrain the endpoint along its planar face up to a visible intersecting boundary. Any curved or incomplete feature remains an approximate mesh/chord measurement. Measure mode does not change ordinary part selection.
- **Specs** edits revision-scoped torque and mass-estimation inputs. Stall torque is not continuous torque; the default 30% stall-use threshold is an illustrative engineering screen, not certification. Provide a hash-bound mechanical profile to enable supported joint-motion, gravity torque and assembly checks.
- **Validate** reopens native geometry, checks hash consistency and exact neutral Boolean intersections, then runs available profile-bound sampled motion, torque and assembly screens. Unspecified or invalid inputs yield UNKNOWN rather than PASS. Positive overlap is reported; failed torque/motion can highlight affected parts. No physical release, continuous collision sweep, FEA, or printability validation is implied.
- **Free pull** selects an individual printed single solid. Drag its surface in the desired direction, adjust influence, preview/undo individual pulls, then Apply. The native candidate is checked and saved as a separate revision; unrelated part bytes must remain unchanged and clashes are reported. This is not arbitrary free-form exact CAD reconstruction, and joint fit must be revalidated.
- **Delete part** publishes a separate native revision removing only the selected component (at least one component must remain). Undo / Ctrl+Z returns to the prior revision without deleting history.
- **Draw** locks the view for local freehand annotations. Sketch vectors and a viewport snapshot are saved by revision; they do not modify CAD. **Reference** accepts a user-provided PNG/JPEG/WebP for a local translucent overlay; no reference image is bundled.
- Model-specific parametric arm generators, contour and constrained stretch recipes, stock donor geometry, and private calibration profiles are not distributed with the public repository. Those controls are unavailable on the public build; generic Free pull and native local revision publishing are available for imported or synthetic geometry.

- Hold **R** and move over a visible surface to paint a region. Release R to stop. The cyan overlay is geometry-anchored to selected display triangles. Hit positions use native millimetre coordinates; triangle indices do not identify original CAD faces. Clear region or change selection/revision to reset. Shortcuts do not apply inside text entry.
- **Share current selection locally** is on by default. It keeps only the current selection/painted-region snapshot in volatile server memory, with exact revision/component/hash, camera and timestamp. No prompt text, voice, or audio is collected. Turning it off, clearing selection, or changing revisions invalidates the snapshot. A snapshot older than ten minutes is marked stale. This does not create a draft or initiate model execution.

## Local client interoperability

The loopback server accepts read-only selection requests from authorized local clients using the current review token:

```powershell
$s = Invoke-RestMethod http://127.0.0.1:4387/api/state
$selection = Invoke-RestMethod http://127.0.0.1:4387/api/current-selection -Headers @{'X-Review-Token'=$s.token}
# Use $selection.selection, ageMs, stale, checkedAt locally. Do not log the token.
```

The app has no built-in AI or arbitrary command runner. Generic Free pull and deletion are native local editors. An authorized local workflow can also prepare revised native component files and explicitly publish a separate checked revision:

1. Create `local-incoming/<staging-id>/manifest.json` and `parts/<component_id>.step`, using a full component collection in common assembly coordinates. Use stable identifiers for unchanged parts. The staging ID must contain only letters, digits, underscores or hyphens. Prepare a different folder for each attempt; the originals are never overwritten.
2. Obtain the intended parent revision from local state and submit that staging ID to the localhost endpoint. The server copies only declared STEP parts into a distinct validation workspace, rebuilds/reopens the native assembly, retests changed component-pair overlaps, confirms seed integrity, and commits a new revision only after the native validation succeeds. Staged source remains untouched. Do not point the server at arbitrary directories.
3. The committed revision appears in Revisions, automatically visible if its parent was current. Undo selects the parent without deleting files.

```powershell
$s = Invoke-RestMethod http://127.0.0.1:4387/api/state
$parent = $s.active.($s.base)
$body = @{ parentRevision=$parent; stagingId='my-staging-id'; label='New nominal review revision' } | ConvertTo-Json
Invoke-RestMethod http://127.0.0.1:4387/api/local-revision -Method Post -Headers @{Origin='http://127.0.0.1:4387';'X-Review-Token'=$s.token} -ContentType 'application/json' -Body $body
```

The local revision route has no model runner or arbitrary command path. It depends only on the local native CAD toolchain. Legacy execution/draft endpoints are disabled; any previously saved local drafts remain archived, unchanged. Export STEP downloads the active native assembly. Positive overlaps are reported for review, not proof of manufacturability.

## Mechanical profile and local interoperability

An optional local mechanical_profile.json (version 1) may accompany a model import or staged revision. Its hashes must match every declared native part. Define only supported motion axes, poses, moving parts, assumptions and sampled assembly paths; no physical claims are inferred from shape. Without a matched authored definition the mechanical result is UNKNOWN. Specs are stored separately in engineering-specs.json. The local APIs /api/specs, /api/validate, /api/selection-context, /api/current-selection and /api/sketch support authorized local collaboration. Keep the loopback service local.

## Smoke test

Run only in a fresh disposable source copy with locally generated synthetic data. Start the server on an unused port, set `ROBOTWORKS_SMOKE_ORIGIN` to that origin, and run `node tests/smoke.mjs`. The test prepares one fixed synthetic 6 mm plate opening using a local CAD utility and publishes/undoes it through the local API. It checks that native assembly validation and protected selection work. After that smoke test, run `node tests/interactive-tools.mjs` for single-part free pull, deletion/undo, revision-bound specs, UNKNOWN without mechanical definitions, and sketch round-trip. Run `node tests/public-ui.mjs` against the isolated demo server to verify the headless viewer; set ROBOTWORKS_BROWSER if Chrome is installed elsewhere. Never use these tests against production data.

## Data and limitations

Local seeds/, local-incoming/, local-work/, revisions/, state.json, old jobs/, and browser/profile data are private runtime working data and ignored by Git. No private geometry, STEP assets, donor CAD, references, sketches, transcripts, credentials, compiled executables or logs belong in source control. The included .ico is an original application icon.

This is an experimental nominal CAD review tool. It does not certify strength, motion, electrical clearance, real hardware fit, assembly safety, fabrication, or printability.

**License:** No license has been selected. Public source visibility alone does not grant permission to reuse or redistribute it. Dependencies have their own terms.

