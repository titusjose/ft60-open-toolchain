/*
 * fmdprog Arduino sketch: Arduino Nano/Uno (ATmega328P, 5 V) or ESP32-S3 (3.3 V). Pick the board in
 * the Arduino IDE; the matching pin block below is used. The main design is the CH32X033 USB board
 * (../ch32x033). Protocol engine: fmdprog_core.h (shared). Serial 115200 8N1.
 *
 * FT60F011A-RB SOP-8: pin 5 = PA0/ICSPCLK, pin 3 = PA1/ICSPDAT, pin 1 = VDD, pin 8 = VSS.
 *   Nano:      D2 -> pin 5    D3 <-> pin 3 (1 k series)    D4 -> pin 1    GND -> pin 8
 *   ESP32-S3:  GPIO4 -> pin 5 GPIO5 <-> pin 3 (1 k series) GPIO6 -> pin 1 GND -> pin 8
 * The VDD pin powers the bare chip directly (a few mA). Put 100 nF across pins 1/8 and no more,
 * so the 10 us power glitch of the entry sequence actually reaches 0 V.
 *
 * ESP32-S3 (written for an ESP32-S3-WROOM-1 N16R8 dev board):
 *  - GPIO 4/5/6 avoid the strapping pins (0, 3, 45, 46), native USB (19, 20), UART0 (43, 44) and
 *    the octal PSRAM pins of R8 modules (35-37).
 *  - Target runs at 3.3 V. Fine for blank chips and the default config (LVR off / 2.0 V); a chip
 *    whose UCFG sets LVR above 3.3 V will not start from this programmer.
 *  - Either USB port works. "COM"/"UART" port: nothing to set. Native "USB" port: set
 *    Tools > USB CDC On Boot > Enabled.
 *  - Timing-critical frames run in a FreeRTOS critical section (interrupts off on this core);
 *    keep Wi-Fi/BT off.
 */
#if defined(ARDUINO_ARCH_ESP32)
/* Direct GPIO registers: pinMode()/digitalWrite() in arduino-esp32 3.x go through its peripheral
 * manager and gpio_config() (locks, logging), which must not run inside a critical section. */
#include "driver/gpio.h"
#include "soc/gpio_reg.h"
#define PIN_CLK 4
#define PIN_DAT 5
#define PIN_VDD 6
#define FP_BIT(p) (1UL << (p))
static portMUX_TYPE fp_mux = portMUX_INITIALIZER_UNLOCKED;
static void hal_irq_off(void) { portENTER_CRITICAL(&fp_mux); }
static void hal_irq_on(void) { portEXIT_CRITICAL(&fp_mux); }
static void fp_out(int pin, int l) { REG_WRITE(l ? GPIO_OUT_W1TS_REG : GPIO_OUT_W1TC_REG, FP_BIT(pin)); }
static void hal_clk(int l) { fp_out(PIN_CLK, l); }
static void hal_dat(int l) { fp_out(PIN_DAT, l); }
static void hal_dat_input(void) { REG_WRITE(GPIO_ENABLE_W1TC_REG, FP_BIT(PIN_DAT)); }
static void hal_dat_output(void) { REG_WRITE(GPIO_ENABLE_W1TS_REG, FP_BIT(PIN_DAT)); }
static int hal_dat_read(void) { return (int)((REG_READ(GPIO_IN_REG) >> PIN_DAT) & 1); }
static void hal_vdd(int on) { fp_out(PIN_VDD, on); }
static void hal_pins_init(void) {
  pinMode(PIN_CLK, OUTPUT);
  pinMode(PIN_VDD, OUTPUT);
  pinMode(PIN_DAT, OUTPUT);
  /* input buffer stays on; hal_dat_input/output only toggle the output enable */
  gpio_set_direction((gpio_num_t)PIN_DAT, GPIO_MODE_INPUT_OUTPUT);
  /* strongest drive (~40 mA) so the VDD pin also sinks the 100 nF quickly in the entry glitch */
  gpio_set_drive_capability((gpio_num_t)PIN_VDD, GPIO_DRIVE_CAP_3);
}
#else
#define PIN_CLK 2
#define PIN_DAT 3
#define PIN_VDD 4
static void hal_irq_off(void) { noInterrupts(); }
static void hal_irq_on(void) { interrupts(); }
static void hal_clk(int l) { digitalWrite(PIN_CLK, l ? HIGH : LOW); }
static void hal_dat(int l) { digitalWrite(PIN_DAT, l ? HIGH : LOW); }
static void hal_dat_input(void) { pinMode(PIN_DAT, INPUT); }
static void hal_dat_output(void) { pinMode(PIN_DAT, OUTPUT); }
static int hal_dat_read(void) { return digitalRead(PIN_DAT); }
static void hal_vdd(int on) { digitalWrite(PIN_VDD, on ? HIGH : LOW); }
static void hal_pins_init(void) {
  pinMode(PIN_CLK, OUTPUT);
  pinMode(PIN_DAT, OUTPUT);
  pinMode(PIN_VDD, OUTPUT);
}
#endif

static void hal_delay_us(uint32_t n) { while (n > 16000) { delayMicroseconds(16000); n -= 16000; } delayMicroseconds((unsigned)n); }
static void hal_delay_ms(uint32_t n) { delay(n); }
static void hal_reply(const char *s) { Serial.println(s); }

#include "fmdprog_core.h"

void setup() {
  hal_pins_init();
  fp_init();
  Serial.begin(115200);
  Serial.println(FMDPROG_VERSION " ready");
}

void loop() {
  while (Serial.available()) fp_feed((uint8_t)Serial.read());
}
