# RobotWorks CAD Review

An experimental **local desktop CAD review** application. Select native STEP components, organize visibility, ask short questions, and create isolated editable CAD drafts. WebGL display meshes come from checked native OCCT B-reps. The app does not convert images to CAD, promise engineering feasibility, or certify manufacturing.

## Start on Windows

Requirements: Node.js 22+, Python 3.12, Chrome or Edge, and the Python packages in requirements.txt. An existing compatible environment can be used. No Node packages are needed. The optional official Codex CLI is only needed for AI questions and editing; no API key integration is provided.

In this source directory, open PowerShell:

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
$env:ROBOTWORKS_PYTHON = (Resolve-Path .\.venv\Scripts\python.exe).Path
.\.venv\Scripts\python.exe make_demo.py
node launcher.mjs
```

The original synthetic fixture is generated locally from code. Nothing is downloaded as CAD data. If a dedicated window does not open, open http://127.0.0.1:4387/ in a local browser. For direct startup, use `node server.mjs`, then open that URL. Stop the server with Ctrl+C if started in the foreground. Set `PORT` to change ports (e.g. 4399). The launcher honors this setting, `ROBOTWORKS_BROWSER` (a local Chrome/Edge executable), and `ROBOTWORKS_PYTHON` (a local Python executable); optional `ROBOTWORKS_PYDEPS` points Python to existing packages. Only loopback is supported; do not expose the server externally.

### Import your own local models

Export each B-rep component as a STEP file in **millimetres and common assembly coordinates**. This is a component collection import, not automatic segmentation of a single assembly STEP file. Create a local source folder containing `manifest.json` and `parts/<component_id>.step`. A manifest example:

```json
{
  "P01_base": {"role":"fixed","color":"graphite","printed":true,"stock":false,"provisional":true},
  "H01_motor": {"role":"fixed","color":"motor","printed":false,"stock":true,"provisional":true}
}
```

Each stable ID must be unique. Colors: graphite, dark, steel, motor, brass, rubber, white; color does not establish material. The explicit `printed` flag is the authoritative print/hardware classification; role, stock and provisional are labels. The import copies only declared STEP parts and those metadata fields, checks validity, builds native assembly STEP and generates display tessellations. It never overwrites an existing seed. Use user-owned/authorized data only.

```powershell
.\.venv\Scripts\python.exe import_model.py MyAssembly .\my-local-input
```

Restart the local server to discover newly registered seeds. Re-import with a **new ID** for a changed baseline.

## Review workflow

- Orbit with left drag; pan with right/middle/Shift drag; zoom with wheel. Fit, Front, Top and Iso views are provided. Pick a component by exact display ID. Use the organized component tree: printed category first, hardware types grouped by naming; uncertain types fall under Other hardware. Expand/collapse arrows, tri-state visibility checkboxes, row hide/show, isolation and the independent printed-only filter. Hidden printed pieces sort to the top, preserving author order within each group.
- **H** hides and deselects the selected part. Clicking a component automatically shows a concise local description from its name and CAD role; **E** refreshes that description. Hold R and move the pointer over a visible component to paint a localized surface region; release R to stop. The cyan overlay uses actual display mesh triangles, with sampled millimetre-space hit positions, not native B-rep face IDs. Clear region resets it; changing selection/revision clears it. Region context is saved only when you explicitly create an Edit draft. Shortcuts do not apply inside text inputs or with modifiers.
- Component descriptions are local and use no AI inference. Share current selection locally is on initially; turn it off at any time. It keeps only the current selection/painted-region snapshot in volatile server memory, with exact revision/component/hash, camera and timestamp, never prompt text or audio. Clearing, deselection, revision changes, and disabling sharing invalidate it. Authorized local clients can use the loopback current-selection endpoint with the current review token; it has no external forwarding and never creates drafts or model calls. Data is marked stale after ten minutes. The former Ask interface is hidden, with its existing local question/history storage and read-only backend retained for compatibility.
- **Edit** enters a distinct draft. Speak or type feedback, choose constraints, and create a separate native revision draft. Cancel a pending job before execution; cancellation is retained in local audit history. Completed revisions can be revisited or undone without deletion.
- With the optional synthetic `DemoFixture`, select `P01_demo_plate`, create a draft in Edit, then Run bounded CAD demo. The deterministic demo cuts one fixed 6 mm cylinder through the plate; it does not interpret natural language and uses no model.
- For live AI: install the official Codex CLI and point `CODEX_BIN` to it if not detected. Run `node signin.mjs` to initiate official ChatGPT login yourself, then Connect local agent. The app does not collect passwords or API keys. It inherits the local Codex default model, does not guarantee an exact model version, and requires confirmation before each live run. Live requests consume applicable ChatGPT plan usage and may transmit question context or selected draft data to the official service. Only submit data you have permission to share. No separate paid API is integrated. Authenticated arbitrary AI execution has not been end-to-end verified; no guarantee of model/tool availability. The bridge uses an official local app-server with approval refusal and read-only/isolated workspace boundaries. Do not treat an experimental agent sandbox as a security boundary for hostile files or prompts.
- Windows: type directly, or focus the field and press Win+H yourself for OS voice typing. The optional `build-voice.ps1` builds the helper if Windows .NET/System.Speech is available; its capability check does not open the microphone. Local recognition may fail and the app falls back to Win+H (Windows may use online speech settings). Microphone recording is not automatic.
- Native revision files are rebuilt/reopened and changed-pair overlaps tested. Successful geometry revisions load automatically. Exact Boolean overlap checks are limited to changed component pairs; an overlap is reported, not a fabrication approval. Export STEP downloads the active assembly.

## Data and safety

Local models under seeds/, local jobs/, revisions/, state.json and browser storage/profile are private working data and ignored by Git. Never commit private CAD, STEP, meshes, donor models, transcripts, credentials, profiles or logs. The public source includes only code/docs; no private model or binary dependencies are distributed.

This experimental app checks nominal solid validity and selected geometric conditions, not strength, joint motion, safety, interference over all configurations, electrical clearance, fit of real parts, or printability. Do not fabricate from a result until qualified independently.

**License:** no license has been selected for this source release. Public visibility alone does not grant permission to reuse or redistribute it. Dependencies have their own terms; install them from their official distribution channels.


### Smoke test (disposable synthetic instance only)
Run make_demo.py in a clean copy, start the server on an unused loopback port, set ROBOTWORKS_SMOKE_ORIGIN to its origin (for example http://127.0.0.1:4399), and run node tests/smoke.mjs. It creates and undoes a fixed synthetic demo revision and tests cancellation; it performs no AI inference. Never run this against production data. Use a different port when another CAD Review instance is running.
