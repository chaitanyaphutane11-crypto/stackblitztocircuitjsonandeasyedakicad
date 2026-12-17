export default async function createWasmModule(opts = {}) {
  const wasmUrl = opts.locateFile
    ? opts.locateFile('converter.wasm')
    : '/wasm/converter.wasm';
  const resp = await fetch(wasmUrl);
  const bytes = await resp.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes);

  function convertCvWithAsio(cvRawJson) {
    const cvData = JSON.parse(cvRawJson);
    const scope = cvData.scopes[0];
    const allNodes = scope.allNodes || [];
    const blockTypes = [
      'Input',
      'HexDisplay',
      'Multiplexer',
      'Splitter',
      'ConstantVal',
      'Adder',
      'Rom',
      'DflipFlop',
      'Clock',
    ];

    const circuitJson = [];
    const nodeToPortId = new Map();
    const srcToSchPort = new Map();
    const srcToPcbPort = new Map();

    let compCounter = 1;
    let portCounter = 1;
    let gridIdx = 0;

    let minPcbX = Infinity,
      maxPcbX = -Infinity;
    let minPcbY = Infinity,
      maxPcbY = -Infinity;
    let hasPcbComps = false;

    const round2 = (val) => Math.round(val * 100) / 100;

    for (const bType of blockTypes) {
      const blocks = scope[bType];
      if (!Array.isArray(blocks)) continue;

      blocks.forEach((block, idx) => {
        const currentCompNum = compCounter++;
        const compId = 'source_component_' + currentCompNum;
        const schCompId = 'schematic_component_' + currentCompNum;
        const pcbCompId = 'pcb_component_' + currentCompNum;
        const label = block.label || bType + '_' + (idx + 1);

        // 1. Source Component
        circuitJson.push({
          type: 'source_component',
          ftype: 'simple_chip',
          source_component_id: compId,
          name: label,
          manufacturer_part_number: 'CV_' + bType,
        });

        // Schematic position (from CV x/y or 5-column grid fallback)
        let schCx = (gridIdx % 5) * 4.5;
        let schCy = -Math.floor(gridIdx / 5) * 4.0;
        if (typeof block.x === 'number' && typeof block.y === 'number') {
          schCx = round2(block.x / 30.0);
          schCy = round2(-block.y / 30.0);
        }

        // PCB position (6-column grid in mm)
        const pcbCx = round2((gridIdx % 6) * 18.0);
        const pcbCy = round2(-Math.floor(gridIdx / 6) * 16.0);
        gridIdx++;

        // Collect block ports first to size packages
        const blockPorts = [];
        const rawNodes = block.customData?.nodes || {};
        for (const [pinName, val] of Object.entries(rawNodes)) {
          const addTemp = (pName, nIdx) => {
            const bitWidth = allNodes[nIdx]?.bitWidth ?? 1;
            blockPorts.push({
              name: pName + '_' + bitWidth + 'bit',
              nodeIdx: nIdx,
              bitWidth,
            });
          };

          if (Array.isArray(val)) {
            val.forEach((nIdx, subI) => addTemp(pinName + '_' + subI, nIdx));
          } else if (typeof val === 'number') {
            addTemp(pinName, val);
          }
        }

        const schHeight = Math.max(1.2, blockPorts.length * 0.4 + 0.4);
        const pinsPerSide = Math.max(1, Math.ceil(blockPorts.length / 2));
        const pcbWidth = 8.0;
        const pcbHeight = Math.max(4.0, pinsPerSide * 1.27 + 1.5);

        minPcbX = Math.min(minPcbX, pcbCx - pcbWidth / 2.0);
        maxPcbX = Math.max(maxPcbX, pcbCx + pcbWidth / 2.0);
        minPcbY = Math.min(minPcbY, pcbCy - pcbHeight / 2.0);
        maxPcbY = Math.max(maxPcbY, pcbCy + pcbHeight / 2.0);
        hasPcbComps = true;

        // 2. Schematic Component
        circuitJson.push({
          type: 'schematic_component',
          schematic_component_id: schCompId,
          source_component_id: compId,
          center: { x: schCx, y: schCy },
          size: { width: 2.0, height: schHeight },
        });

        // 3. PCB Component
        circuitJson.push({
          type: 'pcb_component',
          pcb_component_id: pcbCompId,
          source_component_id: compId,
          center: { x: pcbCx, y: pcbCy },
          width: pcbWidth,
          height: pcbHeight,
          layer: 'top',
          rotation: 0,
        });

        // 4. Source, Schematic & PCB Ports + Pads
        blockPorts.forEach((bp, pIdx) => {
          const currentPortNum = portCounter++;
          const portId = 'source_port_' + currentPortNum;
          const schPortId = 'schematic_port_' + currentPortNum;
          const pcbPortId = 'pcb_port_' + currentPortNum;
          const pcbPadId = 'pcb_smtpad_' + currentPortNum;

          nodeToPortId.set(bp.nodeIdx, portId);

          // Source Port
          circuitJson.push({
            type: 'source_port',
            source_port_id: portId,
            source_component_id: compId,
            name: bp.name,
          });

          // Schematic Port
          const lowerName = bp.name.toLowerCase();
          const isInput =
            lowerName.includes('inp') ||
            lowerName.includes('clock') ||
            lowerName.includes('addr') ||
            lowerName.includes('sel');

          const spx = round2(isInput ? schCx - 1.2 : schCx + 1.2);
          const spy = round2(schCy + schHeight / 2.0 - 0.4 - pIdx * 0.35);

          circuitJson.push({
            type: 'schematic_port',
            schematic_port_id: schPortId,
            source_port_id: portId,
            schematic_component_id: schCompId,
            center: { x: spx, y: spy },
            facing_direction: isInput ? 'left' : 'right',
          });
          srcToSchPort.set(portId, { id: schPortId, x: spx, y: spy });

          // PCB Port & SMT Pad
          const leftSide = pIdx < pinsPerSide;
          const sideIdx = leftSide ? pIdx : pIdx - pinsPerSide;
          const ppx = round2(pcbCx + (leftSide ? -3.2 : 3.2));
          const ppy = round2(
            pcbCy + ((pinsPerSide - 1) * 1.27) / 2.0 - sideIdx * 1.27
          );

          circuitJson.push({
            type: 'pcb_port',
            pcb_port_id: pcbPortId,
            source_port_id: portId,
            pcb_component_id: pcbCompId,
            x: ppx,
            y: ppy,
            layers: ['top'],
          });

          circuitJson.push({
            type: 'pcb_smtpad',
            pcb_smtpad_id: pcbPadId,
            pcb_port_id: pcbPortId,
            pcb_component_id: pcbCompId,
            shape: 'rect',
            x: ppx,
            y: ppy,
            width: 1.2,
            height: 0.6,
            layer: 'top',
          });
          srcToPcbPort.set(portId, { id: pcbPortId, x: ppx, y: ppy });
        });
      });
    }

    // 5. PCB Board Outline
    if (hasPcbComps) {
      circuitJson.push({
        type: 'pcb_board',
        pcb_board_id: 'pcb_board_1',
        center: {
          x: round2((minPcbX + maxPcbX) / 2.0),
          y: round2((minPcbY + maxPcbY) / 2.0),
        },
        width: round2(maxPcbX - minPcbX + 12.0),
        height: round2(maxPcbY - minPcbY + 12.0),
        thickness: 1.6,
        num_layers: 2,
      });
    }

    // 6. Source, Schematic & PCB Traces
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
        const currentTraceNum = traceCounter++;
        const srcTraceId = 'source_trace_' + currentTraceNum;

        circuitJson.push({
          type: 'source_trace',
          source_trace_id: srcTraceId,
          connected_source_port_ids: connectedPorts,
        });

        const startSrcId = connectedPorts[0];

        // Schematic Wires (includes required junctions array)
        if (srcToSchPort.has(startSrcId)) {
          const sPos = srcToSchPort.get(startSrcId);
          for (let i = 1; i < connectedPorts.length; i++) {
            const endSrcId = connectedPorts[i];
            if (!srcToSchPort.has(endSrcId)) continue;
            const ePos = srcToSchPort.get(endSrcId);
            const midX = round2((sPos.x + ePos.x) / 2.0);

            circuitJson.push({
              type: 'schematic_trace',
              schematic_trace_id: `schematic_trace_${currentTraceNum}_${i}`,
              source_trace_id: srcTraceId,
              junctions: [],
              edges: [
                { from: { x: sPos.x, y: sPos.y }, to: { x: midX, y: sPos.y } },
                { from: { x: midX, y: sPos.y }, to: { x: midX, y: ePos.y } },
                { from: { x: midX, y: ePos.y }, to: { x: ePos.x, y: ePos.y } },
              ],
            });
          }
        }

        // PCB Copper Traces
        if (srcToPcbPort.has(startSrcId)) {
          const pStart = srcToPcbPort.get(startSrcId);
          for (let i = 1; i < connectedPorts.length; i++) {
            const endSrcId = connectedPorts[i];
            if (!srcToPcbPort.has(endSrcId)) continue;
            const pEnd = srcToPcbPort.get(endSrcId);
            const midX = round2((pStart.x + pEnd.x) / 2.0);

            circuitJson.push({
              type: 'pcb_trace',
              pcb_trace_id: `pcb_trace_${currentTraceNum}_${i}`,
              source_trace_id: srcTraceId,
              route: [
                {
                  route_type: 'wire',
                  x: pStart.x,
                  y: pStart.y,
                  width: 0.2,
                  layer: 'top',
                  start_pcb_port_id: pStart.id,
                },
                {
                  route_type: 'wire',
                  x: midX,
                  y: pStart.y,
                  width: 0.2,
                  layer: 'top',
                },
                {
                  route_type: 'wire',
                  x: midX,
                  y: pEnd.y,
                  width: 0.2,
                  layer: 'top',
                },
                //Use code with caution.
                {
                  route_type: 'wire',
                  x: pEnd.x,
                  y: pEnd.y,
                  width: 0.2,
                  layer: 'top',
                  end_pcb_port_id: pEnd.id,
                },
              ],
            });
          }
        }
      }
    }
    return JSON.stringify(circuitJson, null, 2);
  }
  return { wasmMemory: instance.exports.memory, convertCvWithAsio };
}
