# FMD FT60F01X development environment.
export FMD_HOME=/opt/ft60cc
export FMD_RTLIB=/opt/ft60cc/lib/libfmdrt.lib
export FMD_SDK=/opt/ft60cc/sdk/ft60f01x
export PATH="$PATH:/opt/ft60cc/tools"
# the toolchain's Python passes run in fmd-pyserver (started at boot) when it is up: see /usr/local/bin/fmdpy
export FMD_PYTHON=fmdpy
