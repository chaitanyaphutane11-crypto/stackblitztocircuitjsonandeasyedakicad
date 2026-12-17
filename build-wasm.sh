#!/usr/bin/env bash
set -e

mkdir -p public/wasm cpp/include/nlohmann

if [ ! -f cpp/include/nlohmann/json.hpp ]; then
  curl -sL https://github.com -o cpp/include/nlohmann/json.hpp
fi

if ! command -v em++ &> /dev/null; then
  git clone --depth 1 https://github.com /tmp/emsdk
  /tmp/emsdk/emsdk install latest
  /tmp/emsdk/emsdk activate latest
  source /tmp/emsdk/emsdk_env.sh
fi

em++ cpp/converter.cpp   -O2   -std=c++17   -Icpp/include   -DBOOST_ASIO_DISABLE_THREADS   -sUSE_BOOST_HEADERS=1   -sMODULARIZE=1   -sEXPORT_ES6=1   -sENVIRONMENT=web   -sALLOW_MEMORY_GROWTH=1   -sNO_DISABLE_EXCEPTION_CATCHING   -lembind   -o public/wasm/converter.js

echo "Build complete: public/wasm/converter.js & converter.wasm"
