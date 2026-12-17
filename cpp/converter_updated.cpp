#include <algorithm>
#include <boost/asio.hpp>
#include <cmath>
#include <cstdint>
#include <emscripten/bind.h>
#include <iomanip>
#include <nlohmann/json.hpp>
#include <queue>
#include <sstream>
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

struct HardwareIcSpec {
    std::string part_number;
    std::string footprint;
    int pin_count;
    double pcb_width;
    double pcb_height;
    bool needs_decoupling;
};

inline double round2(double val) {
    return std::round(val * 100.0) / 100.0;
}

std::string generate_rom_bit_flash(const std::string& cv_raw_json) {
    json cv_data = json::parse(cv_raw_json);
    const auto& scope = cv_data.at("scopes").at(0);
    json flash_outputs = json::array();

    if (!scope.contains("Rom") || !scope["Rom"].is_array()) {
        return flash_outputs.dump(2);
    }

    int idx = 0;
    for (const auto& rom : scope["Rom"]) {
        idx++;
        std::string label = rom.value("label", "");
        if (label.empty()) {
            label = "Rom_" + std::to_string(idx);
        }

        int bit_width = 8;
        std::vector<uint8_t> byte_array;

        if (rom.contains("customData")) {
            const auto& cdata = rom["customData"];
            bit_width = cdata.value("bitWidth", 8);
            int bytes_per_word = std::max(1, (bit_width + 7) / 8);

            if (cdata.contains("data") && cdata["data"].is_array()) {
                for (const auto& word_item : cdata["data"]) {
                    uint64_t numeric_val = 0;
                    if (word_item.is_string()) {
                        std::string s = word_item.get<std::string>();
                        if (s.rfind("0x", 0) == 0 || s.rfind("0X", 0) == 0) {
                            s = s.substr(2);
                        }
                        if (!s.empty()) {
                            numeric_val = std::stoull(s, nullptr, 16);
                        }
                    } else if (word_item.is_number()) {
                        numeric_val = word_item.get<uint64_t>();
                    }

                    for (int b = 0; b < bytes_per_word; ++b) {
                        byte_array.push_back(static_cast<uint8_t>((numeric_val >> (8 * b)) & 0xFF));
                    }
                }
            }
        }

        // Build Intel HEX (.hex) string
        std::ostringstream hex_stream;
        int current_upper_addr = -1;
        size_t total_bytes = byte_array.size();

        for (size_t offset = 0; offset < total_bytes; offset += 16) {
            int upper_addr = static_cast<int>((offset >> 16) & 0xFFFF);
            if (upper_addr != current_upper_addr) {
                current_upper_addr = upper_addr;
                uint8_t u_high = static_cast<uint8_t>((upper_addr >> 8) & 0xFF);
                uint8_t u_low = static_cast<uint8_t>(upper_addr & 0xFF);
                uint8_t ext_cs = static_cast<uint8_t>((~(0x02 + 0x00 + 0x00 + 0x04 + u_high + u_low) + 1) & 0xFF);

                hex_stream << ":02000004"
                           << std::uppercase << std::hex << std::setfill('0')
                           << std::setw(4) << upper_addr
                           << std::setw(2) << static_cast<int>(ext_cs) << "\n";
            }

            size_t chunk_len = std::min<size_t>(16, total_bytes - offset);
            uint8_t byte_count = static_cast<uint8_t>(chunk_len);
            uint8_t addr_high = static_cast<uint8_t>((offset >> 8) & 0xFF);
            uint8_t addr_low = static_cast<uint8_t>(offset & 0xFF);
            uint32_t checksum = byte_count + addr_high + addr_low;

            hex_stream << ":"
                       << std::uppercase << std::hex << std::setfill('0')
                       << std::setw(2) << static_cast<int>(byte_count)
                       << std::setw(4) << static_cast<int>(offset & 0xFFFF)
                       << "00";

            for (size_t i = 0; i < chunk_len; ++i) {
                uint8_t b = byte_array[offset + i];
                checksum += b;
                hex_stream << std::setw(2) << static_cast<int>(b);
            }

            uint8_t twos_comp = static_cast<uint8_t>((~checksum + 1) & 0xFF);
            hex_stream << std::setw(2) << static_cast<int>(twos_comp) << "\n";
        }
        hex_stream << ":00000001FF";

        flash_outputs.push_back({
            {"name", label},
            {"bitWidth", bit_width},
            {"totalBytes", total_bytes},
            {"bytes", byte_array},
            {"intelHex", hex_stream.str()}
        });
    }

    return flash_outputs.dump(2);
}

std::string convert_cv_with_asio(const std::string& cv_raw_json) {
    boost::asio::io_context io_ctx;
    std::string result_output;

    boost::asio::post(io_ctx, [&]() {
        json cv_data = json::parse(cv_raw_json);
        const auto& scope = cv_data.at("scopes").at(0);
        const auto& all_nodes = scope.at("allNodes");

        const std::vector<std::string> block_types = {
            "Adder", "Multiplexer", "DflipFlop", "Rom",
            "Clock", "HexDisplay", "Splitter", "Input", "ConstantVal"
        };

        const std::unordered_map<std::string, HardwareIcSpec> hw_ic_map = {
            {"Adder",       {"SN74HC283DR",      "soic16",  16, 10.3,  6.0,  true}},
            {"Multiplexer", {"SN74HC157DR",      "soic16",  16, 10.3,  6.0,  true}},
            {"DflipFlop",   {"SN74HC74DR",       "soic14",  14,  8.7,  6.0,  true}},
            {"Rom",         {"AT28C64B-15SU",    "soic28",  28, 18.0, 10.3,  true}},
            {"Clock",       {"NE555DR",          "soic8",    8,  5.0,  6.0,  true}},
            {"HexDisplay",  {"CD4511BM96",       "soic16",  16, 10.3,  6.0,  true}},
            {"Splitter",    {"BUS_SPLITTER_0R",  "pinrow8",  8, 10.16, 2.54, false}},
            {"Input",       {"DIP_SW_4POS",      "dip8",     8, 10.16, 7.62, false}},
            {"ConstantVal", {"TIE_HIGH_LOW_10K", "0805",     2,  2.0,  1.25, false}}
        };

        json circuit_json = json::array();
        std::unordered_map<int, std::string> node_to_port_id;
        std::unordered_map<std::string, PortPos> src_to_sch_port;
        std::unordered_map<std::string, PortPos> src_to_pcb_port;
        std::vector<std::string> vcc_port_ids;
        std::vector<std::string> gnd_port_ids;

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

            const auto& hw_spec = hw_ic_map.at(b_type);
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

                circuit_json.push_back({
                    {"type", "source_component"},
                    {"ftype", "simple_chip"},
                    {"source_component_id", comp_id},
                    {"name", label},
                    {"manufacturer_part_number", hw_spec.part_number}
                });

                double sch_cx = (grid_idx % 5) * 5.0;
                double sch_cy = -(grid_idx / 5) * 4.5;
                if (block.contains("x") && block.contains("y") &&
                    block["x"].is_number() && block["y"].is_number()) {
                    sch_cx = round2(block["x"].get<double>() / 30.0);
                    sch_cy = round2(-block["y"].get<double>() / 30.0);
                }

                double pcb_cx = round2((grid_idx % 5) * 24.0);
                double pcb_cy = round2(-(grid_idx / 5) * 20.0);
                grid_idx++;

                struct TempPort {
                    std::string name;
                    int node_idx;
                    std::string power_type;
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
                            block_ports.push_back({p_name + "_" + std::to_string(bw) + "bit", n_idx, ""});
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
if (hw_spec.needs_decoupling) {
block_ports.push_back({"VCC_5V", -1, "VCC"});
block_ports.push_back({"GND", -1, "GND"});
}
double sch_height = std::max(1.4, block_ports.size() * 0.4 + 0.4);
size_t total_pins = std::max<size_t>(block_ports.size(), static_cast<size_t>(hw_spec.pin_count));
size_t pins_per_side = std::max<size_t>(1, (total_pins + 1) / 2);
double pcb_width = hw_spec.pcb_width;
double pcb_height = hw_spec.pcb_height;
min_pcb_x = std::min(min_pcb_x, pcb_cx - pcb_width / 2.0);
max_pcb_x = std::max(max_pcb_x, pcb_cx + pcb_width / 2.0);
min_pcb_y = std::min(min_pcb_y, pcb_cy - pcb_height / 2.0);
max_pcb_y = std::max(max_pcb_y, pcb_cy + pcb_height / 2.0);
has_pcb_comps = true;
circuit_json.push_back({
{"type", "schematic_component"},
{"schematic_component_id", sch_comp_id},
{"source_component_id", comp_id},
{"center", {{"x", sch_cx}, {"y", sch_cy}}},
{"size", {{"width", 2.2}, {"height", sch_height}}}
});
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
for (size_t p_i = 0; p_i < block_ports.size(); ++p_i) {
int current_port_num = port_counter++;
std::string port_id = "source_port_" + std::to_string(current_port_num);
std::string sch_port_id = "schematic_port_" + std::to_string(current_port_num);
std::string pcb_port_id = "pcb_port_" + std::to_string(current_port_num);
std::string pcb_pad_id = "pcb_smtpad_" + std::to_string(current_port_num);
const auto& bp = block_ports[p_i];
if (bp.node_idx >= 0) {
node_to_port_id[bp.node_idx] = port_id;
} else if (bp.power_type == "VCC") {
vcc_port_ids.push_back(port_id);
} else if (bp.power_type == "GND") {
gnd_port_ids.push_back(port_id);
}
circuit_json.push_back({
{"type", "source_port"},
{"source_port_id", port_id},
{"source_component_id", comp_id},
{"name", bp.name}
});
std::string lower_name = bp.name;
std::transform(lower_name.begin(), lower_name.end(), lower_name.begin(), ::tolower);
bool is_input = (lower_name.find("inp") != std::string::npos ||
lower_name.find("clock") != std::string::npos ||
lower_name.find("addr") != std::string::npos ||
lower_name.find("sel") != std::string::npos ||
bp.power_type == "VCC");
double spx = round2(is_input ? (sch_cx - 1.3) : (sch_cx + 1.3));
double spy = round2(sch_cy + (sch_height / 2.0) - 0.4 - (p_i * 0.35));
circuit_json.push_back({
{"type", "schematic_port"},
{"schematic_port_id", sch_port_id},
{"source_port_id", port_id},
{"schematic_component_id", sch_comp_id},
{"center", {{"x", spx}, {"y", spy}}},
{"facing_direction", is_input ? "left" : "right"}
});
src_to_sch_port[port_id] = {sch_port_id, spx, spy};
bool left_side = (p_i < pins_per_side);
size_t side_idx = left_side ? p_i : (p_i - pins_per_side);
double pad_offset_x = (pcb_width / 2.0) - 0.6;
double ppx = round2(pcb_cx + (left_side ? -pad_offset_x : pad_offset_x));
double ppy = round2(pcb_cy + ((pins_per_side - 1) * 1.27 / 2.0) - (side_idx * 1.27));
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
{"width", 1.5},
{"height", 0.6},
{"layer", "top"}
});
src_to_pcb_port[port_id] = {pcb_port_id, ppx, ppy};
}
// Decoupling Capacitor
if (hw_spec.needs_decoupling) {
int cap_num = comp_counter++;
std::string cap_id = "source_component_" + std::to_string(cap_num);
std::string cap_sch_id = "schematic_component_" + std::to_string(cap_num);
std::string cap_pcb_id = "pcb_component_" + std::to_string(cap_num);
double cap_pcb_x = round2(pcb_cx);
double cap_pcb_y = round2(pcb_cy + (pcb_height / 2.0) + 2.5);
circuit_json.push_back({
{"type", "source_component"},
{"ftype", "simple_capacitor"},
{"source_component_id", cap_id},
{"name", "C_BYPASS_" + std::to_string(current_comp_num)},
{"capacitance", "100nF"},
{"manufacturer_part_number", "CL21B104KBCNNNC"}
});
circuit_json.push_back({
{"type", "schematic_component"},
{"schematic_component_id", cap_sch_id},
{"source_component_id", cap_id},
{"center", {{"x", round2(sch_cx + 1.8)}, {"y", round2(sch_cy + sch_height / 2.0)}}},
{"size", {{"width", 0.6}, {"height", 1.0}}}
});
circuit_json.push_back({
{"type", "pcb_component"},
{"pcb_component_id", cap_pcb_id},
{"source_component_id", cap_id},
{"center", {{"x", cap_pcb_x}, {"y", cap_pcb_y}}},
{"width", 2.0},
{"height", 1.25},
{"layer", "top"},
{"rotation", 0}
});
const std::vectorstd::string rails = {"VCC", "GND"};
for (size_t r_idx = 0; r_idx < rails.size(); ++r_idx) {
int c_port_num = port_counter++;
std::string c_port_id = "source_port_" + std::to_string(c_port_num);
std::string c_sch_port_id = "schematic_port_" + std::to_string(c_port_num);
std::string c_pcb_port_id = "pcb_port_" + std::to_string(c_port_num);
double pad_x = round2(cap_pcb_x + (r_idx == 0 ? -0.95 : 0.95));
double sch_px = round2(sch_cx + 1.8);
double sch_py = round2(sch_cy + (sch_height / 2.0) + (r_idx == 0 ? 0.5 : -0.5));
if (rails[r_idx] == "VCC") {
vcc_port_ids.push_back(c_port_id);
} else {
gnd_port_ids.push_back(c_port_id);
}
circuit_json.push_back({
{"type", "source_port"},
{"source_port_id", c_port_id},
{"source_component_id", cap_id},
{"name", rails[r_idx]}
});
circuit_json.push_back({
{"type", "schematic_port"},
{"schematic_port_id", c_sch_port_id},
{"source_port_id", c_port_id},
{"schematic_component_id", cap_sch_id},
{"center", {{"x", sch_px}, {"y", sch_py}}},
{"facing_direction", r_idx == 0 ? "up" : "down"}
});
src_to_sch_port[c_port_id] = {c_sch_port_id, sch_px, sch_py};
circuit_json.push_back({
{"type", "pcb_port"},
{"pcb_port_id", c_pcb_port_id},
{"source_port_id", c_port_id},
{"pcb_component_id", cap_pcb_id},
{"x", pad_x},
{"y", cap_pcb_y},
{"layers", json::array({"top"})}
});
circuit_json.push_back({
{"type", "pcb_smtpad"},
{"pcb_smtpad_id", "pcb_smtpad_" + std::to_string(c_port_num)},
{"pcb_port_id", c_pcb_port_id},
{"pcb_component_id", cap_pcb_id},
{"shape", "rect"},
{"x", pad_x},
{"y", cap_pcb_y},
{"width", 1.0},
{"height", 1.2},
{"layer", "top"}
});
src_to_pcb_port[c_port_id] = {c_pcb_port_id, pad_x, cap_pcb_y};
}
}
}
}
if (has_pcb_comps) {
circuit_json.push_back({
{"type", "pcb_board"},
{"pcb_board_id", "pcb_board_1"},
{"center", {
{"x", round2((min_pcb_x + max_pcb_x) / 2.0)},
{"y", round2((min_pcb_y + max_pcb_y) / 2.0)}
}},
{"width", round2((max_pcb_x - min_pcb_x) + 16.0)},
{"height", round2((max_pcb_y - min_pcb_y) + 16.0)},
{"thickness", 1.6},
{"num_layers", 2}
});
}
int trace_counter = 1;
auto emit_net_traces = [&](const std::vectorstd::string& connected_ports,
const std::string& layer,
double trace_width) {
if (connected_ports.size() < 2) return;
int current_trace_num = trace_counter++;
std::string src_trace_id = "source_trace_" + std::to_string(current_trace_num);
circuit_json.push_back({
{"type", "source_trace"},
{"source_trace_id", src_trace_id},
{"connected_source_port_ids", connected_ports}
});
const std::string& start_src_id = connected_ports[0];
if (src_to_sch_port.count(start_src_id)) {
const auto& s_pos = src_to_sch_port[start_src_id];
for (size_t i = 1; i < connected_ports.size(); ++i) {
const std::string& end_src_id = connected_ports[i];
if (!src_to_sch_port.count(end_src_id)) continue;
const auto& e_pos = src_to_sch_port[end_src_id];
double mid_x = round2((s_pos.x + e_pos.x) / 2.0);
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
if (src_to_pcb_port.count(start_src_id)) {
const auto& p_start = src_to_pcb_port[start_src_id];
for (size_t i = 1; i < connected_ports.size(); ++i) {
const std::string& end_src_id = connected_ports[i];
if (!src_to_pcb_port.count(end_src_id)) continue;
const auto& p_end = src_to_pcb_port[end_src_id];
double mid_x = round2((p_start.x + p_end.x) / 2.0);
circuit_json.push_back({
{"type", "pcb_trace"},
{"pcb_trace_id", "pcb_trace_" + std::to_string(current_trace_num) + "_" + std::to_string(i)},
{"source_trace_id", src_trace_id},
{"route", json::array({
{{"route_type", "wire"}, {"x", p_start.x}, {"y", p_start.y}, {"width", trace_width}, {"layer", layer}, {"start_pcb_port_id", p_start.id}},
{{"route_type", "wire"}, {"x", mid_x}, {"y", p_start.y}, {"width", trace_width}, {"layer", layer}},
{{"route_type", "wire"}, {"x", mid_x}, {"y", p_end.y}, {"width", trace_width}, {"layer", layer}},
{{"route_type", "wire"}, {"x", p_end.x}, {"y", p_end.y}, {"width", trace_width}, {"layer", layer}, {"end_pcb_port_id", p_end.id}}
})}
});
}
}
};
std::unordered_set visited;
int total_nodes = static_cast(all_nodes.size());
for (int start_node = 0; start_node < total_nodes; ++start_node) {
if (visited.count(start_node)) continue;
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
std::vectorstd::string connected_ports;
for (int n : net_nodes) {
auto found = node_to_port_id.find(n);
if (found != node_to_port_id.end()) {
connected_ports.push_back(found->second);
}
}
emit_net_traces(connected_ports, "top", 0.25);
}
emit_net_traces(vcc_port_ids, "top", 0.5);
emit_net_traces(gnd_port_ids, "bottom", 0.5);
result_output = circuit_json.dump(2);
});
io_ctx.run();
return result_output;
}
std::string convert_cv_with_bit_flash(const std::string& cv_raw_json) {
json combined = {
{"circuitJson", json::parse(convert_cv_with_asio(cv_raw_json))},
{"romFlashImages", json::parse(generate_rom_bit_flash(cv_raw_json))}
};
return combined.dump(2);
}
EMSCRIPTEN_BINDINGS(cv_converter_module) {
emscripten::function("convertCvWithAsio", &convert_cv_with_asio);
emscripten::function("generateRomBitFlash", &generate_rom_bit_flash);
emscripten::function("convertCvWithBitFlash", &convert_cv_with_bit_flash);
}