# An FMD FT60F01X project. Build with `make` (or Ctrl+Shift+B in the IDE).
#   make        build/app.hex (FMD encoding, ready to flash) and build/build/app.pic14.map
#   make dis    disassemble the HEX (FMD and Microchip mnemonics)
#   make sim    run it on the instruction-set simulator (core, Timer0, interrupts, EEPROM)
#   make clean
# The compiler is ft60cc: SDCC (pic14) + whole-program optimisation passes + gputils + the FMD re-encoder
# (/opt/ft60cc, https://github.com/titusjose/ft60-open-toolchain).
NAME ?= app
SRC  := $(wildcard src/*.c)
HDR  := $(wildcard src/*.h)

build/$(NAME).hex: $(SRC) $(HDR) Makefile
	@mkdir -p build
	ft60cc -o build/$(NAME) $(SRC)

dis: build/$(NAME).hex
	python3 /opt/ft60cc/tools/fmddis.py build/$(NAME).hex

sim: build/$(NAME).hex
	python3 /opt/ft60cc/tools/fmdsim.py build/$(NAME).hex --max 4000000

clean:
	rm -rf build

.PHONY: dis sim clean
