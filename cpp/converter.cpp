#include <boost/asio.hpp>
#include <emscripten/bind.h>
#include <nlohmann/json.hpp>
#include <queue>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

using json = nlohmann::json;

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
        int comp_counter = 1;
        int port_counter = 1;

        for (const auto& b_type : block_types) {
            if (!scope.contains(b_type) || !scope[b_type].is_array()) {
                continue;
            }

            int idx = 0;
            for (const auto& block : scope[b_type]) {
                idx++;
                std::string comp_id = "source_component_" + std::to_string(comp_counter++);
                std::string label = block.value("label", "");
                if (label.empty()) {
                    label = b_type + "_" + std::to_string(idx);
                }

                circuit_json.push_back({
                    {"type", "source_component"},
                    {"ftype", "simple_chip"},
                    {"source_component_id", comp_id},
                    {"name", label},
                    {"manufacturer_part_number", "CV_" + b_type}
                });

                if (block.contains("customData") && block["customData"].contains("nodes")) {
                    const auto& raw_nodes = block["customData"]["nodes"];
                    for (auto it = raw_nodes.begin(); it != raw_nodes.end(); ++it) {
                        const std::string& pin_name = it.key();
                        const auto& val = it.value();

                        auto register_port = [&](const std::string& p_name, int n_idx) {
                            std::string port_id = "source_port_" + std::to_string(port_counter++);
                            node_to_port_id[n_idx] = port_id;
                            int bit_width = 1;
                            if (n_idx >= 0 && n_idx < static_cast<int>(all_nodes.size())) {
                                bit_width = all_nodes[n_idx].value("bitWidth", 1);
                            }
                            circuit_json.push_back({
                                {"type", "source_port"},
                                {"source_port_id", port_id},
                                {"source_component_id", comp_id},
                                {"name", p_name + "_" + std::to_string(bit_width) + "bit"}
                            });
                        };

                        if (val.is_array()) {
                            for (size_t sub_i = 0; sub_i < val.size(); ++sub_i) {
                                register_port(pin_name + "_" + std::to_string(sub_i), val[sub_i].get<int>());
                            }
                        } else if (val.is_number_integer()) {
                            register_port(pin_name, val.get<int>());
                        }
                    }
                }
            }
        }

        std::unordered_set<int> visited;
        int trace_counter = 1;
        int total_nodes = static_cast<int>(all_nodes.size());

        for (int start_node = 0; start_node < total_nodes; ++start_node) {
            if (visited.count(start_node)) {
                continue;
            }

            std::vector<int> net_nodes;
            std::queue<int> q;
            q.push(start_node);
            visited.insert(start_node);

            while (!q.empty()) {
                int curr = q.front();
                q.pop();
                net_nodes.push_back(curr);

                if (all_nodes[curr].contains("connections")) {
                    for (const auto& neighbor_val : all_nodes[curr]["connections"]) {
                        int neighbor = neighbor_val.get<int>();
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
                circuit_json.push_back({
                    {"type", "source_trace"},
                    {"source_trace_id", "source_trace_" + std::to_string(trace_counter++)},
                    {"connected_source_port_ids", connected_ports}
                });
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
