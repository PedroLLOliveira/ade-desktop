# Uso: make build PLATFORM=mac|linux|windows
# Cada pacote deve ser gerado no próprio sistema: o .dmg exige macOS e o .msi exige Windows (WiX).
PLATFORM ?=

.PHONY: build

build:
ifeq ($(PLATFORM),mac)
	node scripts/package-native.mjs dmg
else ifeq ($(PLATFORM),linux)
	bash scripts/package-linux.sh
else ifeq ($(PLATFORM),windows)
	node scripts/package-native.mjs msi
else
	$(error Informe PLATFORM=mac, linux ou windows)
endif
