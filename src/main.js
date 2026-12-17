import JSZip from "jszip";
import createWasmModule from "./wasm/converter.js";
import {
  CircuitJsonToKicadSchConverter,
  CircuitJsonToKicadPcbConverter,
  CircuitJsonToKicadProConverter,
} from "circuit-json-to-kicad";

const fileInput = document.getElementById("cvFileInput");
const convertBtn = document.getElementById("convertBtn");
const downloadJsonBtn = document.getElementById("downloadJsonBtn");
const downloadZipBtn = document.getElementById("downloadZipBtn");
const statusEl = document.getElementById("status");
const outputArea = document.getElementById("outputArea");

let wasmInstance = null;
let rawCvText = "";
let generatedCircuitJsonStr = "";
let baseFileName = "bn_circuit";

function triggerDownload(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

(async () => {
  try {
    wasmInstance = await createWasmModule({
      locateFile: (path) => `/wasm/${path}`,
    });
    statusEl.textContent = "Boost.Asio Wasm Ready. Select your .cv file.";
  } catch (err) {
    statusEl.textContent = `Wasm load failed: ${err.message}. Run npm run build:wasm first.`;
  }
})();

fileInput.addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  rawCvText = await file.text();
  baseFileName = file.name.replace(/.[^/.]+$/, "").replace(/[^a-zA-Z0-9_-]/g, "_") || "bn_circuit";
  statusEl.textContent = `Loaded "${file.name}" (${rawCvText.length} bytes).`;
  if (wasmInstance) convertBtn.disabled = false;
});

convertBtn.addEventListener("click", () => {
  if (!wasmInstance || !rawCvText) return;
  try {
    const t0 = performance.now();
    generatedCircuitJsonStr = wasmInstance.convertCvWithAsio(rawCvText);
    const t1 = performance.now();

    outputArea.value = generatedCircuitJsonStr;
    const parsed = JSON.parse(generatedCircuitJsonStr);
    statusEl.textContent = `Converted ${parsed.length} Circuit JSON elements in ${(t1 - t0).toFixed(2)} ms via Boost.Asio Wasm.`;

    downloadJsonBtn.disabled = false;
    downloadZipBtn.disabled = false;
  } catch (err) {
    statusEl.textContent = `Conversion error: ${err.message}`;
  }
});

downloadJsonBtn.addEventListener("click", () => {
  if (!generatedCircuitJsonStr) return;
  const blob = new Blob([generatedCircuitJsonStr], { type: "application/json;charset=utf-8" });
  triggerDownload(`${baseFileName}.circuit.json`, blob);
});

downloadZipBtn.addEventListener("click", async () => {
  if (!generatedCircuitJsonStr) return;
  try {
    statusEl.textContent = "Generating KiCad & EasyEDA ZIP bundle...";
    const circuitJson = JSON.parse(generatedCircuitJsonStr);

    const pro = new CircuitJsonToKicadProConverter(circuitJson, {
      projectName: baseFileName,
      schematicFilename: `${baseFileName}.kicad_sch`,
      pcbFilename: `${baseFileName}.kicad_pcb`,
    });
    pro.runUntilFinished();

    const sch = new CircuitJsonToKicadSchConverter(circuitJson);
    sch.runUntilFinished();

    const pcb = new CircuitJsonToKicadPcbConverter(circuitJson);
    pcb.runUntilFinished();

    const zip = new JSZip();
    zip.file(`${baseFileName}.kicad_pro`, pro.getOutputString());
    zip.file(`${baseFileName}.kicad_sch`, sch.getOutputString());
    zip.file(`${baseFileName}.kicad_pcb`, pcb.getOutputString());

    const zipBlob = await zip.generateAsync({ type: "blob" });
    triggerDownload(`${baseFileName}_kicad_easyeda.zip`, zipBlob);
    statusEl.textContent = `Downloaded ${baseFileName}_kicad_easyeda.zip (ready for EasyEDA File > Open > KiCad).`;
  } catch (err) {
    statusEl.textContent = `Export error: ${err.message}`;
  }
});
