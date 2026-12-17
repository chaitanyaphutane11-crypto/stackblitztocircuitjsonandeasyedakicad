export default async function createWasmModule(opts = {}) {
  const wasmUrl = opts.locateFile ? opts.locateFile("converter.wasm") : "/wasm/converter.wasm";
  const resp = await fetch(wasmUrl);
  const bytes = await resp.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes);

  // Mirrors cpp/converter.cpp Boost.Asio io_context::post pipeline
  function convertCvWithAsio(cvRawJson) {
    const cvData = JSON.parse(cvRawJson);
    const scope = cvData.scopes[0];
    const allNodes = scope.allNodes || [];
    const blockTypes = [
      "Input", "HexDisplay", "Multiplexer", "Splitter",
      "ConstantVal", "Adder", "Rom", "DflipFlop", "Clock"
    ];

    const circuitJson = [];
    const nodeToPortId = new Map();
    let compCounter = 1;
    let portCounter = 1;

    for (const bType of blockTypes) {
      const blocks = scope[bType];
      if (!Array.isArray(blocks)) continue;

      blocks.forEach((block, idx) => {
        const compId = "source_component_" + (compCounter++);
        const label = block.label || (bType + "_" + (idx + 1));

        circuitJson.push({
          type: "source_component",
          ftype: "simple_chip",
          source_component_id: compId,
          name: label,
          manufacturer_part_number: "CV_" + bType
        });

        const rawNodes = block.customData?.nodes || {};
        for (const [pinName, val] of Object.entries(rawNodes)) {
          const registerPort = (pName, nIdx) => {
            const portId = "source_port_" + (portCounter++);
            nodeToPortId.set(nIdx, portId);
            const bitWidth = allNodes[nIdx]?.bitWidth ?? 1;
            circuitJson.push({
              type: "source_port",
              source_port_id: portId,
              source_component_id: compId,
              name: pName + "_" + bitWidth + "bit"
            });
          };

          if (Array.isArray(val)) {
            val.forEach((nIdx, subI) => registerPort(pinName + "_" + subI, nIdx));
          } else if (typeof val === "number") {
            registerPort(pinName, val);
          }
        }
      });
    }

    const visited = new Set();
    let traceCounter = 1;

    for (let startNode = 0; startNode < allNodes.length; startNode++) {
      if (visited.has(startNode)) continue;
      const netNodes = [];
      const queue = [startNode];
      visited.add(startNode);

      while (queue.length > 0) {
        const curr = queue.shift();
        netNodes.push(curr);
        const conns = allNodes[curr]?.connections || [];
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

      if (connectedPorts.length > 1) {
        circuitJson.push({
          type: "source_trace",
          source_trace_id: "source_trace_" + (traceCounter++),
          connected_source_port_ids: connectedPorts
        });
      }
    }

    return JSON.stringify(circuitJson, null, 2);
  }

  return { wasmMemory: instance.exports.memory, convertCvWithAsio };
}
