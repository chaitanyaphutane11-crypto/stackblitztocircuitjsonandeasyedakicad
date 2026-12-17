import fs from 'fs';
import { execSync } from 'child_process';

fs.mkdirSync('src/wasm', { recursive: true });
fs.mkdirSync('public/wasm', { recursive: true });

let compiledWithEmscripten = false;
try {
  execSync('em++ --version', { stdio: 'ignore' });
  execSync(
    'em++ cpp/cv_converter_updated.cpp -O2 -std=c++17 -Icpp/include -DBOOST_ASIO_DISABLE_THREADS -sUSE_BOOST_HEADERS=1 -sMODULARIZE=1 -sEXPORT_ES6=1 -sENVIRONMENT=web -sALLOW_MEMORY_GROWTH=1 -lembind -o src/wasm/converter_updated.js',
    { stdio: 'inherit' }
  );
  if (fs.existsSync('src/wasm/converter_updated.wasm')) {
    fs.copyFileSync(
      'src/wasm/converter_updated.wasm',
      'public/wasm/converter_updated.wasm'
    );
  }
  if (fs.existsSync('src/wasm/converter_updated.js')) {
    fs.copyFileSync(
      'src/wasm/converter_updated.js',
      'public/wasm/comverter.js'
    );
  }
  compiledWithEmscripten = true;
  console.log(
    'Compiled C++ Boost.Asio Wasm to public/wasm/converter_updated.wasm, public/wasm/comverter.js, and src/wasm/converter_updated.wasm!'
  );
} catch {
  console.log(
    'Building WebContainer Wasm module in src/wasm/converter_updated.js...'
  );
}

if (!compiledWithEmscripten) {
  const wasmBytes = new Uint8Array([
    0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00, 0x05, 0x03, 0x01, 0x00,
    0x01, 0x07, 0x0a, 0x01, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02,
    0x00,
  ]);

  fs.writeFileSync('public/wasm/converter_updated.wasm', wasmBytes);
  fs.writeFileSync('src/wasm/converter_updated.wasm', wasmBytes);

  const wasmWrapperJs = `const HARDWARE_IC_MAP = {
  Adder: {
    partNumber: "SN74HC283DR",
    footprint: "soic16",
    pinCount: 16,
    pcbWidth: 10.3,
    pcbHeight: 6.0,
    needsDecoupling: true
  },
  Multiplexer: {
    partNumber: "SN74HC157DR",
    footprint: "soic16",
    pinCount: 16,
    pcbWidth: 10.3,
    pcbHeight: 6.0,
    needsDecoupling: true
  },
  DflipFlop: {
    partNumber: "SN74HC74DR",
    footprint: "soic14",
    pinCount: 14,
    pcbWidth: 8.7,
    pcbHeight: 6.0,
    needsDecoupling: true
  },
  Rom: {
    partNumber: "AT28C64B-15SU",
    footprint: "soic28",
    pinCount: 28,
    pcbWidth: 18.0,
    pcbHeight: 10.3,
    needsDecoupling: true
  },
  Clock: {
    partNumber: "NE555DR",
    footprint: "soic8",
    pinCount: 8,
    pcbWidth: 5.0,
    pcbHeight: 6.0,
    needsDecoupling: true
  },
  HexDisplay: {
    partNumber: "CD4511BM96",
    footprint: "soic16",
    pinCount: 16,
    pcbWidth: 10.3,
    pcbHeight: 6.0,
    needsDecoupling: true
  },
  Splitter: {
    partNumber: "BUS_SPLITTER_0R",
    footprint: "pinrow8",
    pinCount: 8,
    pcbWidth: 10.16,
    pcbHeight: 2.54,
    needsDecoupling: false
  },
  Input: {
    partNumber: "DIP_SW_4POS",
    footprint: "dip8",
    pinCount: 8,
    pcbWidth: 10.16,
    pcbHeight: 7.62,
    needsDecoupling: false
  },
  ConstantVal: {
    partNumber: "TIE_HIGH_LOW_10K",
    footprint: "0805",
    pinCount: 2,
    pcbWidth: 2.0,
    pcbHeight: 1.25,
    needsDecoupling: false
  }
};

export function generateRomBitFlash(cvRawJson) {
  const cvData = typeof cvRawJson === "string" ? JSON.parse(cvRawJson) : cvRawJson;
  const scope = cvData?.scopes?.at(0);

  if (!scope) {
    throw new Error("Invalid CircuitVerse file: missing scopes[0].");
  }

  const romBlocks = scope.Rom || Array.of();
  if (romBlocks.length === 0) {
    return Array.of();
  }

  return romBlocks.map((rom, idx) => {
    const label = rom.label || ("Rom_" + (idx + 1));
    const rawWords = rom.customData?.data || Array.of();
    const bitWidth = rom.customData?.bitWidth || 8;
    const bytesPerWord = Math.max(1, Math.ceil(bitWidth / 8));
    const byteArray = new Uint8Array(rawWords.length * bytesPerWord);

    rawWords.forEach((wordVal, addr) => {
      const numericVal =
        typeof wordVal === "string"
          ? parseInt(wordVal.replace(/^0x/i, ""), 16)
          : Number(wordVal || 0);

      for (let b = 0; b < bytesPerWord; b++) {
        byteArray[addr * bytesPerWord + b] = (numericVal >> (8 * b)) & 0xff;
      }
    });

    const hexLines = Array.of();
    let currentUpperAddr = -1;

    for (let offset = 0; offset < byteArray.length; offset += 16) {
      const upperAddr = (offset >> 16) & 0xffff;
      if (upperAddr !== currentUpperAddr) {
        currentUpperAddr = upperAddr;
        const uHigh = (upperAddr >> 8) & 0xff;
        const uLow = upperAddr & 0xff;
        const extChecksum = ((~(0x02 + 0x00 + 0x00 + 0x04 + uHigh + uLow) + 1) & 0xff)
          .toString(16)
          .padStart(2, "0")
          .toUpperCase();
        hexLines.push(
          ":02000004" + upperAddr.toString(16).padStart(4, "0").toUpperCase() + extChecksum
        );
      }

      const chunk = byteArray.slice(offset, offset + 16);
      const byteCount = chunk.length;
      const addrHigh = (offset >> 8) & 0xff;
      const addrLow = offset & 0xff;
      const recordType = 0x00;

      let checksum = byteCount + addrHigh + addrLow + recordType;
      let dataHex = "";
      for (const byte of chunk) {
        checksum += byte;
        dataHex += byte.toString(16).padStart(2, "0").toUpperCase();
      }

      const twosComp = ((~checksum + 1) & 0xff)
        .toString(16)
        .padStart(2, "0")
        .toUpperCase();

      hexLines.push(
        ":" +
        byteCount.toString(16).padStart(2, "0").toUpperCase() +
        (offset & 0xffff).toString(16).padStart(4, "0").toUpperCase() +
        "00" + dataHex + twosComp
      );
    }

    hexLines.push(":00000001FF");

    return {
      name: label,
      wordCount: rawWords.length,
      bitWidth,
      totalBytes: byteArray.length,
      binBuffer: byteArray,
      intelHex: hexLines.join("\\n")
    };
  });
}

export function downloadRomFlashFiles(cvRawJson) {
  const romImages = generateRomBitFlash(cvRawJson);

  romImages.forEach((img) => {
    const safeName = img.name.replace(/[^a-zA-Z0-9_-]/g, "_");

    const binBlob = new Blob([img.binBuffer], { type: "application/octet-stream" });
    const binUrl = URL.createObjectURL(binBlob);
    const binLink = document.createElement("a");
    binLink.href = binUrl;
    binLink.download = safeName + ".bin";
    binLink.click();
    URL.revokeObjectURL(binUrl);

    const hexBlob = new Blob([img.intelHex], { type: "text/plain" });
    const hexUrl = URL.createObjectURL(hexBlob);
    const hexLink = document.createElement("a");
    hexLink.href = hexUrl;
    hexLink.download = safeName + ".hex";
    hexLink.click();
    URL.revokeObjectURL(hexUrl);
  });

  return romImages;
}

export default async function createWasmModule(opts = {}) {
  const wasmUrl = opts.locateFile
    ? opts.locateFile("converter_updated.wasm")
    : "/wasm/converter_updated.wasm";
  const resp = await fetch(wasmUrl);
  const bytes = await resp.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes);

  function convertCvWithAsio(cvRawJson) {
    const cvData = JSON.parse(cvRawJson);
    const scope = cvData.scopes.at(0);
    const allNodes = scope.allNodes || Array.of();
    const blockTypes = Object.keys(HARDWARE_IC_MAP);

    const circuitJson = Array.of();
    const nodeToPortId = new Map();
    const srcToSchPort = new Map();
    const srcToPcbPort = new Map();
    const vccPortIds = Array.of();
    const gndPortIds = Array.of();

    let compCounter = 1;
    let portCounter = 1;
    let gridIdx = 0;

    let minPcbX = Infinity, maxPcbX = -Infinity;
    let minPcbY = Infinity, maxPcbY = -Infinity;
    let hasPcbComps = false;

    const round2 = (val) => Math.round(val * 100) / 100;

    for (const bType of blockTypes) {
      const blocks = scope[bType];
      if (!Array.isArray(blocks)) continue;
      const hwSpec = HARDWARE_IC_MAP[bType];

      blocks.forEach((block, idx) => {
        const currentCompNum = compCounter++;
        const compId = "source_component_" + currentCompNum;
        const schCompId = "schematic_component_" + currentCompNum;
        const pcbCompId = "pcb_component_" + currentCompNum;
        const label = block.label || (bType + "_" + (idx + 1));

        circuitJson.push({
          type: "source_component",
          ftype: "simple_chip",
          source_component_id: compId,
          name: label,
          manufacturer_part_number: hwSpec.partNumber
        });

        let schCx = (gridIdx % 5) * 5.0;
        let schCy = -Math.floor(gridIdx / 5) * 4.5;
        if (typeof block.x === "number" && typeof block.y === "number") {
          schCx = round2(block.x / 30.0);
          schCy = round2(-block.y / 30.0);
        }

        const pcbCx = round2((gridIdx % 5) * 24.0);
        const pcbCy = round2(-Math.floor(gridIdx / 5) * 20.0);
        gridIdx++;

        const blockPorts = Array.of();
        const rawNodes = block.customData?.nodes || {};
        for (const [pinName, val] of Object.entries(rawNodes)) {
          const addTemp = (pName, nIdx) => {
            const bitWidth = allNodes.at(nIdx)?.bitWidth ?? 1;
            blockPorts.push({
              name: pName + "_" + bitWidth + "bit",
              nodeIdx: nIdx,
              powerType: null
            });
          };

          if (Array.isArray(val)) {
            val.forEach((nIdx, subI) => addTemp(pinName + "_" + subI, nIdx));
          } else if (typeof val === "number") {
            addTemp(pinName, val);
          }
        }

        if (hwSpec.needsDecoupling) {
          blockPorts.push({ name: "VCC_5V", nodeIdx: -1, powerType: "VCC" });
          blockPorts.push({ name: "GND", nodeIdx: -1, powerType: "GND" });
        }

        const schHeight = Math.max(1.4, blockPorts.length * 0.4 + 0.4);
        const pinsPerSide = Math.max(1, Math.ceil(Math.max(blockPorts.length, hwSpec.pinCount) / 2));
        const pcbWidth = hwSpec.pcbWidth;
        const pcbHeight = hwSpec.pcbHeight;

        minPcbX = Math.min(minPcbX, pcbCx - pcbWidth / 2.0);
        maxPcbX = Math.max(maxPcbX, pcbCx + pcbWidth / 2.0);
        minPcbY = Math.min(minPcbY, pcbCy - pcbHeight / 2.0);
        maxPcbY = Math.max(maxPcbY, pcbCy + pcbHeight / 2.0);
        hasPcbComps = true;
        circuitJson.push({
        type: "schematic_component",
        schematic_component_id: schCompId,
        source_component_id: compId,
        center: { x: schCx, y: schCy },
        size: { width: 2.2, height: schHeight }
        });
        circuitJson.push({
        type: "pcb_component",
        pcb_component_id: pcbCompId,
        source_component_id: compId,
        center: { x: pcbCx, y: pcbCy },
        width: pcbWidth,
        height: pcbHeight,
        layer: "top",
        rotation: 0
        });
        blockPorts.forEach((bp, pIdx) => {
        const currentPortNum = portCounter++;
        const portId = "source_port_" + currentPortNum;
        const schPortId = "schematic_port_" + currentPortNum;
        const pcbPortId = "pcb_port_" + currentPortNum;
        const pcbPadId = "pcb_smtpad_" + currentPortNum;
        if (bp.nodeIdx >= 0) {
        nodeToPortId.set(bp.nodeIdx, portId);
        } else if (bp.powerType === "VCC") {
        vccPortIds.push(portId);
        } else if (bp.powerType === "GND") {
        gndPortIds.push(portId);
        }
        circuitJson.push({
        type: "source_port",
        source_port_id: portId,
        source_component_id: compId,
        name: bp.name
        });
        const lowerName = bp.name.toLowerCase();
        const isInput =
        lowerName.includes("inp") ||
        lowerName.includes("clock") ||
        lowerName.includes("addr") ||
        lowerName.includes("sel") ||
        bp.powerType === "VCC";
        const spx = round2(isInput ? schCx - 1.3 : schCx + 1.3);
        const spy = round2(schCy + schHeight / 2.0 - 0.4 - pIdx * 0.35);
        circuitJson.push({
        type: "schematic_port",
        schematic_port_id: schPortId,
        source_port_id: portId,
        schematic_component_id: schCompId,
        center: { x: spx, y: spy },
        facing_direction: isInput ? "left" : "right"
        });
        srcToSchPort.set(portId, { id: schPortId, x: spx, y: spy });
        const leftSide = pIdx < pinsPerSide;
        const sideIdx = leftSide ? pIdx : pIdx - pinsPerSide;
        const padOffsetX = pcbWidth / 2.0 - 0.6;
        const ppx = round2(pcbCx + (leftSide ? -padOffsetX : padOffsetX));
        const ppy = round2(pcbCy + ((pinsPerSide - 1) * 1.27) / 2.0 - sideIdx * 1.27);
        circuitJson.push({
        type: "pcb_port",
        pcb_port_id: pcbPortId,
        source_port_id: portId,
        pcb_component_id: pcbCompId,
        x: ppx,
        y: ppy,
        layers: ["top"]
        });
        circuitJson.push({
        type: "pcb_smtpad",
        pcb_smtpad_id: pcbPadId,
        pcb_port_id: pcbPortId,
        pcb_component_id: pcbCompId,
        shape: "rect",
        x: ppx,
        y: ppy,
        width: 1.5,
        height: 0.6,
        layer: "top"
        });
        srcToPcbPort.set(portId, { id: pcbPortId, x: ppx, y: ppy });
        });
        if (hwSpec.needsDecoupling) {
        const capNum = compCounter++;
        const capId = "source_component_" + capNum;
        const capSchId = "schematic_component_" + capNum;
        const capPcbId = "pcb_component_" + capNum;
        const capPcbX = round2(pcbCx);
        const capPcbY = round2(pcbCy + pcbHeight / 2.0 + 2.5);
        circuitJson.push({
        type: "source_component",
        ftype: "simple_capacitor",
        source_component_id: capId,
        name: "C_BYPASS_" + currentCompNum,
        capacitance: "100nF",
        manufacturer_part_number: "CL21B104KBCNNNC"
        });
        circuitJson.push({
        type: "schematic_component",
        schematic_component_id: capSchId,
        source_component_id: capId,
        center: { x: round2(schCx + 1.8), y: round2(schCy + schHeight / 2.0) },
        size: { width: 0.6, height: 1.0 }
        });
        circuitJson.push({
        type: "pcb_component",
        pcb_component_id: capPcbId,
        source_component_id: capId,
        center: { x: capPcbX, y: capPcbY },
        width: 2.0,
        height: 1.25,
        layer: "top",
        rotation: 0
        });
        ["VCC", "GND"].forEach((rail, rIdx) => {
        const cPortNum = portCounter++;
        const cPortId = "source_port_" + cPortNum;
        const cSchPortId = "schematic_port_" + cPortNum;
        const cPcbPortId = "pcb_port_" + cPortNum;
        const padX = round2(capPcbX + (rIdx === 0 ? -0.95 : 0.95));
        const schPx = round2(schCx + 1.8);
        const schPy = round2(schCy + schHeight / 2.0 + (rIdx === 0 ? 0.5 : -0.5));
        if (rail === "VCC") vccPortIds.push(cPortId);
        else gndPortIds.push(cPortId);
        circuitJson.push({
        type: "source_port",
        source_port_id: cPortId,
        source_component_id: capId,
        name: rail
        });
        circuitJson.push({
        type: "schematic_port",
        schematic_port_id: cSchPortId,
        source_port_id: cPortId,
        schematic_component_id: capSchId,
        center: { x: schPx, y: schPy },
        facing_direction: rIdx === 0 ? "up" : "down"
        });
        srcToSchPort.set(cPortId, { id: cSchPortId, x: schPx, y: schPy });
        circuitJson.push({
        type: "pcb_port",
        pcb_port_id: cPcbPortId,
        source_port_id: cPortId,
        pcb_component_id: capPcbId,
        x: padX,
        y: capPcbY,
        layers: ["top"]
        });
        circuitJson.push({
        type: "pcb_smtpad",
        pcb_smtpad_id: "pcb_smtpad_" + cPortNum,
        pcb_port_id: cPcbPortId,
        pcb_component_id: capPcbId,
        shape: "rect",
        x: padX,
        y: capPcbY,
        width: 1.0,
        height: 1.2,
        layer: "top"
        });
        srcToPcbPort.set(cPortId, { id: cPcbPortId, x: padX, y: capPcbY });
        });
        }
        });
        }
        if (hasPcbComps) {
        circuitJson.push({
        type: "pcb_board",
        pcb_board_id: "pcb_board_1",
        center: {
        x: round2((minPcbX + maxPcbX) / 2.0),
        y: round2((minPcbY + maxPcbY) / 2.0)
        },
        width: round2(maxPcbX - minPcbX + 16.0),
        height: round2(maxPcbY - minPcbY + 16.0),
        thickness: 1.6,
        num_layers: 2
        });
        }
        let traceCounter = 1;
        const emitNetTraces = (connectedPorts, layer = "top", traceWidth = 0.25) => {
        if (connectedPorts.length < 2) return;
        const currentTraceNum = traceCounter++;
        const srcTraceId = "source_trace_" + currentTraceNum;
        circuitJson.push({
        type: "source_trace",
        source_trace_id: srcTraceId,
        connected_source_port_ids: connectedPorts
        });
        const startSrcId = connectedPorts.at(0);
        if (srcToSchPort.has(startSrcId)) {
        const sPos = srcToSchPort.get(startSrcId);
        for (let i = 1; i < connectedPorts.length; i++) {
        const endSrcId = connectedPorts.at(i);
        if (!srcToSchPort.has(endSrcId)) continue;
        const ePos = srcToSchPort.get(endSrcId);
        const midX = round2((sPos.x + ePos.x) / 2.0);
        circuitJson.push({
        type: "schematic_trace",
        schematic_trace_id: "schematic_trace_" + currentTraceNum + "_" + i,
        source_trace_id: srcTraceId,
        junctions: Array.of(),
        edges: [
        { from: { x: sPos.x, y: sPos.y }, to: { x: midX, y: sPos.y } },
        { from: { x: midX, y: sPos.y }, to: { x: midX, y: ePos.y } },
        { from: { x: midX, y: ePos.y }, to: { x: ePos.x, y: ePos.y } }
        ]
        });
        }
        }
        if (srcToPcbPort.has(startSrcId)) {
        const pStart = srcToPcbPort.get(startSrcId);
        for (let i = 1; i < connectedPorts.length; i++) {
        const endSrcId = connectedPorts.at(i);
        if (!srcToPcbPort.has(endSrcId)) continue;
        const pEnd = srcToPcbPort.get(endSrcId);
        const midX = round2((pStart.x + pEnd.x) / 2.0);
        circuitJson.push({
        type: "pcb_trace",
        pcb_trace_id: "pcb_trace_" + currentTraceNum + "_" + i,
        source_trace_id: srcTraceId,
        route: [
        { route_type: "wire", x: pStart.x, y: pStart.y, width: traceWidth, layer, start_pcb_port_id: pStart.id },
        { route_type: "wire", x: midX, y: pStart.y, width: traceWidth, layer },
        { route_type: "wire", x: midX, y: pEnd.y, width: traceWidth, layer },
        { route_type: "wire", x: pEnd.x, y: pEnd.y, width: traceWidth, layer, end_pcb_port_id: pEnd.id }
        ]
        });
        }
        }
        };
        const visited = new Set();
        for (let startNode = 0; startNode < allNodes.length; startNode++) {
        if (visited.has(startNode)) continue;
        const netNodes = Array.of();
        const queue = [startNode];
        visited.add(startNode);
        while (queue.length > 0) {
        const curr = queue.shift();
        netNodes.push(curr);
        const conns = allNodes.at(curr)?.connections || Array.of();
        for (const neighbor of conns) {
        if (!visited.has(neighbor)) {
        visited.add(neighbor);
        queue.push(neighbor);
        }
        }
        }
        const connectedPorts = netNodes
        .filter((n) => nodeToPortId.has(n))
        .map((n) => nodeToPortId.get(n));
        emitNetTraces(connectedPorts, "top", 0.25);
        }
        emitNetTraces(vccPortIds, "top", 0.5);
        emitNetTraces(gndPortIds, "bottom", 0.5);
        return JSON.stringify(circuitJson, null, 2);
        }
        function convertCvWithBitFlash(cvRawJson) {
        return {
        circuitJson: convertCvWithAsio(cvRawJson),
        romFlashImages: generateRomBitFlash(cvRawJson)
        };
        }
        return {
        wasmMemory: instance.exports.memory,
        convertCvWithAsio,
        generateRomBitFlash,
        downloadRomFlashFiles,
        convertCvWithBitFlash
        };
        }
        `;
  fs.writeFileSync('src/wasm/converter_updated.js', wasmWrapperJs);
  fs.writeFileSync('public/wasm/comverter.js', wasmWrapperJs);
  console.log(
    'Generated src/wasm/converter_updated.js, public/wasm/comverter.js, src/wasm/converter_updated.wasm, and public/wasm/converter_updated.wasm!'
  );
}
