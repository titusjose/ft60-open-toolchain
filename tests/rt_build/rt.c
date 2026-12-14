
#include <ft60f01x.h>
volatile uint8_t a8, b8, r8; volatile int8_t s8, t8, q8;
volatile uint16_t a16, b16, r16; volatile int16_t s16, t16, q16;
volatile uint32_t a32, b32, r32; volatile int32_t s32, t32, q32;
void main(void) {
  r8 = a8 * b8; r8 = a8 / b8; r8 = a8 % b8; q8 = s8 / t8; q8 = s8 % t8; q8 = s8 * t8;
  r16 = a16 * b16; r16 = a16 / b16; r16 = a16 % b16; q16 = s16 / t16; q16 = s16 % t16;
  r32 = a32 * b32; r32 = a32 / b32; r32 = a32 % b32; q32 = s32 / t32; q32 = s32 % t32;
}
void mixed(void) {             /* never called: only links the mixed-sign helpers */
  __asm
  extern __mulsuchar
  extern __muluschar
  call __mulsuchar
  call __muluschar
  __endasm;
}
