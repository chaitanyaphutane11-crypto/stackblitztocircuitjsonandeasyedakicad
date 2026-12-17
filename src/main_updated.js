import JSZip from 'jszip';
import createWasmModule from './wasm/converter_updated.js';
import {
  CircuitJsonToKicadSchConverter,
  CircuitJsonToKicadPcbConverter,
  CircuitJsonToKicadProConverter,
} from 'circuit-json-to-kicad';

const fileInput = document.getElementById('cvFileInput');
const convertBtn = document.getElementById('convertBtn');
const downloadJsonBtn = document.getElementById('downloadJsonBtn');
const downloadZipBtn = document.getElementById('downloadZipBtn');
const downloadFlashBtn = document.getElementById('downloadFlashBtn');
const statusEl = document.getElementById('status');
const outputArea = document.getElementById('outputArea');

let wasmInstance = null;
let rawCvText = '';
let generatedCircuitJsonStr = '';
let generatedRomFlashImages = Array.of();
let baseFileName = 'bn_circuit';

function triggerDownload(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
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
    statusEl.textContent = 'Boost.Asio Wasm Ready. Select your .cv file.';
  } catch (err) {
    statusEl.textContent = `Wasm load failed: ${err.message}. Run npm run build:wasm first.`;
  }
})();

fileInput.addEventListener('change', async (e) => {
  const file = e.target.files?.item(0);
  if (!file) return;
  rawCvText = await file.text();
  baseFileName =
    file.name.replace(/\.[^/.]+$/, '').replace(/[^a-zA-Z0-9_-]/g, '_') ||
    'bn_circuit';
  statusEl.textContent = `Loaded "${file.name}" (${rawCvText.length} bytes).`;
  if (wasmInstance) convertBtn.disabled = false;
});

convertBtn.addEventListener('click', () => {
  if (!wasmInstance || !rawCvText) return;
  try {
    const t0 = performance.now();
    const { circuitJson, romFlashImages } =
      wasmInstance.convertCvWithBitFlash(rawCvText);
    generatedCircuitJsonStr = circuitJson;
    generatedRomFlashImages = romFlashImages || Array.of();
    const t1 = performance.now();

    outputArea.value = generatedCircuitJsonStr;
    const parsed = JSON.parse(generatedCircuitJsonStr);
    const romSummary =
      generatedRomFlashImages.length > 0
        ? ` + ${generatedRomFlashImages.length} ROM flash image(s)`
        : '';

    statusEl.textContent = `Converted ${
      parsed.length
    } Circuit JSON elements${romSummary} in ${(t1 - t0).toFixed(2)} ms.`;

    downloadJsonBtn.disabled = false;
    downloadZipBtn.disabled = false;
    if (downloadFlashBtn) {
      downloadFlashBtn.disabled = generatedRomFlashImages.length === 0;
    }
  } catch (err) {
    statusEl.textContent = `Conversion error: ${err.message}`;
  }
});

downloadJsonBtn.addEventListener('click', () => {
  if (!generatedCircuitJsonStr) return;
  const blob = new Blob([generatedCircuitJsonStr], {
    type: 'application/json;charset=utf-8',
  });
  triggerDownload(`${baseFileName}.circuit.json`, blob);
});

if (downloadFlashBtn) {
  downloadFlashBtn.addEventListener('click', () => {
    if (!wasmInstance || !rawCvText) return;
    const images = wasmInstance.downloadRomFlashFiles(rawCvText);
    if (images.length === 0) {
      statusEl.textContent = 'No ROM blocks found in this .cv file.';
    } else {
      statusEl.textContent = `Downloaded .bin and .hex flash files for ${images.length} ROM chip(s).`;
    }
  });
}

downloadZipBtn.addEventListener('click', async () => {
  if (!generatedCircuitJsonStr) return;
  try {
    statusEl.textContent =
      'Generating KiCad, EasyEDA & ROM Flash ZIP bundle...';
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

    generatedRomFlashImages.forEach((img) => {
      const safeRomName = img.name.replace(/[^a-zA-Z0-9_-]/g, '_');
      zip.file(`firmware/${safeRomName}.bin`, img.binBuffer);
      zip.file(`firmware/${safeRomName}.hex`, img.intelHex);
    });

    const zipBlob = await zip.generateAsync({ type: 'blob' });
    triggerDownload(`${baseFileName}_kicad_easyeda_flash.zip`, zipBlob);

    const flashNote =
      generatedRomFlashImages.length > 0
        ? ` + ${generatedRomFlashImages.length} ROM .bin/.hex image(s) in /firmware`
        : '';
    statusEl.textContent = `Downloaded ${baseFileName}_kicad_easyeda_flash.zip${flashNote}.`;
  } catch (err) {
    statusEl.textContent = `Export error: ${err.message}`;
  }
});
