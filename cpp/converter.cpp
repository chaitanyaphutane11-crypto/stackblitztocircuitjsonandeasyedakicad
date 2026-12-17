#include <algorithm>
#include <boost/asio.hpp>
#include <cmath>
#include <emscripten/bind.h>
#include <nlohmann/json.hpp>
#include <queue>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

using json = nlohmann::json;

struct PortPos {
    std::string id;
    double x;
    double y;
};

std::string convert_cv_with_asio(const std::string& cv_raw_json) {
    boost::asio::io_context io_ctx;
    std::string result_output;

    boost::asio::post(io_ctx, [&]() {
        json cv_data = json::parse(cv_raw_json);
        const auto& scope = cv_data.at("scopes").at(0);
        const auto& all_nodes = scope.at("allNodes");

        const std::vector<std::string> block_types = {
            "Input", "HexDisplay", "Multiplexer", "Splitter",
            "ConstantVal", "Adder", "Rom", "DflipFlop", "Clock"
        };

        json circuit_json = json::array();
        std::unordered_map<int, std::string> node_to_port_id;
        std::unordered_map<std::string, PortPos> src_to_sch_port;
        std::unordered_map<std::string, PortPos> src_to_pcb_port;

        int comp_counter = 1;
        int port_counter = 1;
        int grid_idx = 0;

        double min_pcb_x = 1e9, max_pcb_x = -1e9;
        double min_pcb_y = 1e9, max_pcb_y = -1e9;
        bool has_pcb_comps = false;

        for (const auto& b_type : block_types) {
            if (!scope.contains(b_type) || !scope[b_type].is_array()) {
                continue;
            }

            int idx = 0;
            for (const auto& block : scope[b_type]) {
                idx++;
                int current_comp_num = comp_counter++;
                std::string comp_id = "source_component_" + std::to_string(current_comp_num);
                std::string sch_comp_id = "schematic_component_" + std::to_string(current_comp_num);
                std::string pcb_comp_id = "pcb_component_" + std::to_string(current_comp_num);

                std::string label = block.value("label", "");
                if (label.empty()) {
                    label = b_type + "_" + std::to_string(idx);
                }

                // 1. Source Component
                circuit_json.push_back({
                    {"type", "source_component"},
                    {"ftype", "simple_chip"},
                    {"source_component_id", comp_id},
                    {"name", label},
                    {"manufacturer_part_number", "CV_" + b_type}
                });

                // Schematic position (from CV x/y or 5-column grid fallback)
                double sch_cx = (grid_idx % 5) * 4.5;
                double sch_cy = -(grid_idx / 5) * 4.0;
                if (block.contains("x") && block.contains("y") &&
                    block["x"].is_number() && block["y"].is_number()) {
                    sch_cx = std::round((block["x"].get<double>() / 30.0) * 100.0) / 100.0;
                    sch_cy = std::round((-block["y"].get<double>() / 30.0) * 100.0) / 100.0;
                }

                // PCB position (6-column grid in mm)
                double pcb_cx = std::round(((grid_idx % 6) * 18.0) * 100.0) / 100.0;
                double pcb_cy = std::round((-(grid_idx / 6) * 16.0) * 100.0) / 100.0;
                grid_idx++;

                struct TempPort {
                    std::string name;
                    int node_idx;
                    int bit_width;
                };
                std::vector<TempPort> block_ports;

                if (block.contains("customData") && block["customData"].contains("nodes")) {
                    const auto& raw_nodes = block["customData"]["nodes"];
                    for (auto it = raw_nodes.begin(); it != raw_nodes.end(); ++it) {
                        const std::string& pin_name = it.key();
                        const auto& val = it.value();

                        auto add_temp = [&](const std::string& p_name, int n_idx) {
                            int bw = 1;
                            if (n_idx >= 0 && n_idx < static_cast<int>(all_nodes.size())) {
                                bw = all_nodes[n_idx].value("bitWidth", 1);
                            }
                            block_ports.push_back({p_name + "_" + std::to_string(bw) + "bit", n_idx, bw});
                        };

                        if (val.is_array()) {
                            for (size_t sub_i = 0; sub_i < val.size(); ++sub_i) {
                                add_temp(pin_name + "_" + std::to_string(sub_i), val[sub_i].get<int>());
                            }
                        } else if (val.is_number_integer()) {
                            add_temp(pin_name, val.get<int>());
                        }
                    }
                }

                double sch_height = std::max(1.2, block_ports.size() * 0.4 + 0.4);
                size_t pins_per_side = std::max<size_t>(1, (block_ports.size() + 1) / 2);
                double pcb_width = 8.0;
                double pcb_height = std::max(4.0, pins_per_side * 1.27 + 1.5);

                min_pcb_x = std::min(min_pcb_x, pcb_cx - pcb_width / 2.0);
                max_pcb_x = std::max(max_pcb_x, pcb_cx + pcb_width / 2.0);
                min_pcb_y = std::min(min_pcb_y, pcb_cy - pcb_height / 2.0);
                max_pcb_y = std::max(max_pcb_y, pcb_cy + pcb_height / 2.0);
                has_pcb_comps = true;

                // 2. Schematic Component
                circuit_json.push_back({
                    {"type", "schematic_component"},
                    {"schematic_component_id", sch_comp_id},
                    {"source_component_id", comp_id},
                    {"center", {{"x", sch_cx}, {"y", sch_cy}}},
                    {"size", {{"width", 2.0}, {"height", sch_height}}}
                });

                // 3. PCB Component
                circuit_json.push_back({
                    {"type", "pcb_component"},
                    {"pcb_component_id", pcb_comp_id},
                    {"source_component_id", comp_id},
                    {"center", {{"x", pcb_cx}, {"y", pcb_cy}}},
                    {"width", pcb_width},
                    {"height", pcb_height},
                    {"layer", "top"},
                    {"rotation", 0}
                });

                // 4. Source, Schematic & PCB Ports + Pads
                for (size_t p_i = 0; p_i < block_ports.size(); ++p_i) {
                    int current_port_num = port_counter++;
                    std::string port_id = "source_port_" + std::to_string(current_port_num);
                    std::string sch_port_id = "schematic_port_" + std::to_string(current_port_num);
                    std::string pcb_port_id = "pcb_port_" + std::to_string(current_port_num);
                    std::string pcb_pad_id = "pcb_smtpad_" + std::to_string(current_port_num);
                    const auto& bp = block_ports[p_i];

                    node_to_port_id[bp.node_idx] = port_id;

                    // Source Port
                    circuit_json.push_back({
                        {"type", "source_port"},
                        {"source_port_id", port_id},
                        {"source_component_id", comp_id},
                        {"name", bp.name}
                    });

                    // Schematic Port
                    std::string lower_name = bp.name;
                    std::transform(lower_name.begin(), lower_name.end(), lower_name.begin(), ::tolower);
                    bool is_input = (lower_name.find("inp") != std::string::npos ||
                                     lower_name.find("clock") != std::string::npos ||
                                     lower_name.find("addr") != std::string::npos ||
                                     lower_name.find("sel") != std::string::npos);

                    double spx = std::round((is_input ? (sch_cx - 1.2) : (sch_cx + 1.2)) * 100.0) / 100.0;
                    double spy = std::round((sch_cy + (sch_height / 2.0) - 0.4 - (p_i * 0.35)) * 100.0) / 100.0;

                    circuit_json.push_back({
                        {"type", "schematic_port"},
                        {"schematic_port_id", sch_port_id},
                        {"source_port_id", port_id},
                        {"schematic_component_id", sch_comp_id},
                        {"center", {{"x", spx}, {"y", spy}}},
                        {"facing_direction", is_input ? "left" : "right"}
                    });
                    src_to_sch_port[port_id] = {sch_port_id, spx, spy};

                    // PCB Port & SMT Pad
                    bool left_side = (p_i < pins_per_side);
                    size_t side_idx = left_side ? p_i : (p_i - pins_per_side);
                    double ppx = std::round((pcb_cx + (left_side ? -3.2 : 3.2)) * 100.0) / 100.0;
                    double ppy = std::round((pcb_cy + ((pins_per_side - 1) * 1.27 / 2.0) - (side_idx * 1.27)) * 100.0) / 100.0;

                    circuit_json.push_back({
                        {"type", "pcb_port"},
                        {"pcb_port_id", pcb_port_id},
                        {"source_port_id", port_id},
                        {"pcb_component_id", pcb_comp_id},
                        {"x", ppx},
                        {"y", ppy},
                        {"layers", json::array({"top"})}
                    });

                    circuit_json.push_back({
                        {"type", "pcb_smtpad"},
                        {"pcb_smtpad_id", pcb_pad_id},
                        {"pcb_port_id", pcb_port_id},
                        {"pcb_component_id", pcb_comp_id},
                        {"shape", "rect"},
                        {"x", ppx},
                        {"y", ppy},
                        {"width", 1.2},
                        {"height", 0.6},
                        {"layer", "top"}
                    });
src_to_pcb_port[port_id] = {pcb_port_id, ppx, ppy};
}
}
}
// 5. PCB Board Outline
if (has_pcb_comps) {
double board_w = std::round(((max_pcb_x - min_pcb_x) + 12.0) * 100.0) / 100.0;
double board_h = std::round(((max_pcb_y - min_pcb_y) + 12.0) * 100.0) / 100.0;
double board_cx = std::round(((min_pcb_x + max_pcb_x) / 2.0) * 100.0) / 100.0;
double board_cy = std::round(((min_pcb_y + max_pcb_y) / 2.0) * 100.0) / 100.0;
circuit_json.push_back({
{"type", "pcb_board"},
{"pcb_board_id", "pcb_board_1"},
{"center", {{"x", board_cx}, {"y", board_cy}}},
{"width", board_w},
{"height", board_h},
{"thickness", 1.6},
{"num_layers", 2}
});
}
// 6. Source, Schematic & PCB Traces
std::unordered_set visited;
int trace_counter = 1;
int total_nodes = static_cast(all_nodes.size());
for (int start_node = 0; start_node < total_nodes; ++start_node) {
if (visited.count(start_node)) {
continue;
}
std::vector net_nodes;
std::queue q;
q.push(start_node);
visited.insert(start_node);
while (!q.empty()) {
int curr = q.front();
q.pop();
net_nodes.push_back(curr);
if (all_nodes[curr].contains("connections")) {
for (const auto& neighbor_val : all_nodes[curr]["connections"]) {
int neighbor = neighbor_val.get();
if (!visited.count(neighbor)) {
visited.insert(neighbor);
q.push(neighbor);
}
}
}
}
json connected_ports = json::array();
for (int n : net_nodes) {
auto found = node_to_port_id.find(n);
if (found != node_to_port_id.end()) {
connected_ports.push_back(found->second);
}
}
if (connected_ports.size() > 1) {
int current_trace_num = trace_counter++;
std::string src_trace_id = "source_trace_" + std::to_string(current_trace_num);
circuit_json.push_back({
{"type", "source_trace"},
{"source_trace_id", src_trace_id},
{"connected_source_port_ids", connected_ports}
});
std::string start_src_id = connected_ports[0].getstd::string();
// Schematic Wires (includes required junctions array)
if (src_to_sch_port.count(start_src_id)) {
const auto& s_pos = src_to_sch_port[start_src_id];
for (size_t i = 1; i < connected_ports.size(); ++i) {
std::string end_src_id = connected_ports[i].getstd::string();
if (!src_to_sch_port.count(end_src_id)) continue;
const auto& e_pos = src_to_sch_port[end_src_id];
double mid_x = std::round(((s_pos.x + e_pos.x) / 2.0) * 100.0) / 100.0;
circuit_json.push_back({
{"type", "schematic_trace"},
{"schematic_trace_id", "schematic_trace_" + std::to_string(current_trace_num) + "_" + std::to_string(i)},
{"source_trace_id", src_trace_id},
{"junctions", json::array()},
{"edges", json::array({
{{"from", {{"x", s_pos.x}, {"y", s_pos.y}}}, {"to", {{"x", mid_x}, {"y", s_pos.y}}}},
{{"from", {{"x", mid_x}, {"y", s_pos.y}}}, {"to", {{"x", mid_x}, {"y", e_pos.y}}}},
{{"from", {{"x", mid_x}, {"y", e_pos.y}}}, {"to", {{"x", e_pos.x}, {"y", e_pos.y}}}}
})}
});
}
}
// PCB Copper Traces
if (src_to_pcb_port.count(start_src_id)) {
const auto& p_start = src_to_pcb_port[start_src_id];
for (size_t i = 1; i < connected_ports.size(); ++i) {
std::string end_src_id = connected_ports[i].getstd::string();
if (!src_to_pcb_port.count(end_src_id)) continue;
const auto& p_end = src_to_pcb_port[end_src_id];
double mid_x = std::round(((p_start.x + p_end.x) / 2.0) * 100.0) / 100.0;
circuit_json.push_back({
{"type", "pcb_trace"},
{"pcb_trace_id", "pcb_trace_" + std::to_string(current_trace_num) + "_" + std::to_string(i)},
{"source_trace_id", src_trace_id},
{"route", json::array({
{{"route_type", "wire"}, {"x", p_start.x}, {"y", p_start.y}, {"width", 0.2}, {"layer", "top"}, {"start_pcb_port_id", p_start.id}},
{{"route_type", "wire"}, {"x", mid_x}, {"y", p_start.y}, {"width", 0.2}, {"layer", "top"}},
{{"route_type", "wire"}, {"x", mid_x}, {"y", p_end.y}, {"width", 0.2}, {"layer", "top"}},
{{"route_type", "wire"}, {"x", p_end.x}, {"y", p_end.y}, {"width", 0.2}, {"layer", "top"}, {"end_pcb_port_id", p_end.id}}
})}
});
}
}
}
}
result_output = circuit_json.dump(2);
});
io_ctx.run();
return result_output;
}
EMSCRIPTEN_BINDINGS(cv_converter_module) {
emscripten::function("convertCvWithAsio", &convert_cv_with_asio);
}