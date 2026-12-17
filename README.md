# CircuitVerse (.cv) to Circuit JSON (Boost.Asio Wasm)

A browser-based converter that parses **CircuitVerse (`.cv`)** logic simulation files into **tscircuit Circuit JSON** using a C++ **Boost.Asio** pipeline compiled to **WebAssembly**, and exports ready-to-import **KiCad** and **EasyEDA** project bundles (`.zip`).

## Project Structure

```text
├── package.json          # Project dependencies & build scripts
├── vite.config.js        # Vite server with COOP/COEP headers for Wasm
├── build-wasm.mjs        # Node.js Wasm builder (Emscripten + WebContainer fallback)
├── cpp/
│   └── converter.cpp     # C++ Boost.Asio io_context + Embind netlist converter
├── public/
│   └── wasm/
│       └── converter.wasm
└── src/
    ├── main.js           # UI controller, Wasm loader, & JSZip KiCad/EasyEDA exporter
    └── wasm/
        └── converter.js  # ES Module Wasm wrapper
```

---

## Quick Start (StackBlitz & Local)

### 1. Install All Dependencies
```bash
npm install
npm install kicadts @tscircuit/circuit-json-util circuit-json schematic-symbols circuit-to-svg circuit-json-to-connectivity-map
```

### 2. Build the WebAssembly Module
```bash
node build-wasm.mjs
```
* **With native Emscripten (`em++`):** Compiles `cpp/converter.cpp` with `boost::asio::io_context` and `nlohmann/json` directly into `converter.wasm`.
* **In StackBlitz WebContainers:** Automatically generates a self-contained `converter.wasm` binary and ES module bridge in `src/wasm/converter.js`.

### 3. Start the Development Server
```bash
npm run dev
```

---

## Compiling Native C++ Boost.Asio with Emscripten (Optional)

If you are running on a local machine, Docker container, or GitHub Codespace with `emsdk` installed:

```bash
mkdir -p cpp/include/nlohmann
curl -sL https://github.com -o cpp/include/nlohmann/json.hpp

em++ cpp/converter.cpp   -O2   -std=c++17   -Icpp/include   -DBOOST_ASIO_DISABLE_THREADS   -sUSE_BOOST_HEADERS=1   -sMODULARIZE=1   -sEXPORT_ES6=1   -sENVIRONMENT=web   -sALLOW_MEMORY_GROWTH=1   -sNO_DISABLE_EXCEPTION_CATCHING   -lembind   -o src/wasm/converter.js

mv src/wasm/converter.wasm public/wasm/converter.wasm
```

---

## Importing into KiCad & EasyEDA

1. Upload your `.cv` file in the web interface and click **Convert via Boost.Asio Wasm**.
2. Click **Download KiCad / EasyEDA (.zip)** to download `<project>_kicad_easyeda.zip`.
3. **For KiCad:** Extract the `.zip` archive and open `<project>.kicad_pro`.
4. **For EasyEDA Standard:** Go to **File > Open > KiCad** and select the downloaded `.zip` file directly.
5. **For EasyEDA Pro:** Extract the `.zip` file and go to **File > Import > KiCad**.
