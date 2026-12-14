/*
 * fmdprog for CH32X033F8P6 (TSSOP20): USB CDC (virtual serial port) programmer for FMD MCUs.
 * Protocol engine: ../fmdprog/fmdprog_core.h (shared with the Arduino version).
 * USB stack: WCH's SimulateCDC example (openwch/ch32x035, EVT/EXAM/USB/USBFS/DEVICE/SimulateCDC),
 * fetched by build.py; cdc_bridge.c replaces its UART bridge so no UART is used.
 *
 * Pins (see docs/PROGRAMMER.md "CH32X033 board"):
 *   PA0 (pin 14)  -> ICSPCLK  (target PA0)      via 100 R
 *   PA1 (pin 15) <-> ICSPDAT  (target PA1)      via 100 R
 *   PA4 (pin 19)  -> VDD_EN#  P-MOSFET gate, low = target powered (10k pull-up to 5V)
 *   PA5 (pin 20)  -> VDD_DIS  N-MOSFET gate, high = discharge target VDD (100k pull-down)
 *   PA6 (pin 1)   -> LED      on while the target is powered
 *   PC16/PC17 (pins 5/6) USB D-/D+, PC18/PC19 SWD, PA2/PA3 free (debug UART header)
 */
#include "debug.h"
#include "ch32x035_usbfs_device.h"
#include "UART.h"
#include <string.h>

#define CLK_PIN 0
#define DAT_PIN 1
#define VEN_PIN 4
#define DIS_PIN 5
#define LED_PIN 6

#define CFG_OUT_PP 0x3u      /* MODE=11 output 50 MHz, CNF=00 push-pull */
#define CFG_IN_FLT 0x4u      /* MODE=00 input, CNF=01 floating */

static inline void pin_cfg(uint32_t pin, uint32_t cfg)
{
    GPIOA->CFGLR = (GPIOA->CFGLR & ~(0xFu << (pin * 4))) | (cfg << (pin * 4));
}
#define PIN_HI(p) (GPIOA->BSHR = (1u << (p)))
#define PIN_LO(p) (GPIOA->BCR = (1u << (p)))

static void hal_clk(int l) { if (l) PIN_HI(CLK_PIN); else PIN_LO(CLK_PIN); }
static void hal_dat(int l) { if (l) PIN_HI(DAT_PIN); else PIN_LO(DAT_PIN); }
static void hal_dat_input(void) { pin_cfg(DAT_PIN, CFG_IN_FLT); }
static void hal_dat_output(void) { pin_cfg(DAT_PIN, CFG_OUT_PP); }
static int hal_dat_read(void) { return (GPIOA->INDR >> DAT_PIN) & 1; }

static void hal_vdd(int on)
{
    if (on) {                 /* never have both transistors on */
        PIN_LO(DIS_PIN);
        PIN_LO(VEN_PIN);
        PIN_HI(LED_PIN);
    } else {
        PIN_HI(VEN_PIN);
        PIN_HI(DIS_PIN);
        PIN_LO(LED_PIN);
    }
}

static void hal_delay_us(uint32_t n) { if (n) Delay_Us(n); }
static void hal_delay_ms(uint32_t n) { while (n--) Delay_Us(1000); }
static void hal_irq_off(void) { __disable_irq(); }
static void hal_irq_on(void) { __enable_irq(); }

/* ---- USB CDC transmit: whole reply line + CRLF, in 64-byte packets, ZLP if needed ---- */
static uint8_t tx_line[720];

static int wait_ep3_free(void)
{
    uint32_t t = 0;
    while (USBFS_Endp_Busy[DEF_UEP3]) {
        if (++t > 4000000u) return 0;           /* host not reading: drop the reply */
    }
    return 1;
}

static void hal_reply(const char *s)
{
    uint16_t n = (uint16_t)strlen(s);
    if (n > sizeof tx_line - 2) n = sizeof tx_line - 2;
    memcpy(tx_line, s, n);
    tx_line[n++] = '\r';
    tx_line[n++] = '\n';
    uint16_t off = 0, last = 0;
    while (off < n) {
        uint16_t k = (uint16_t)((n - off) > DEF_USBD_FS_PACK_SIZE ? DEF_USBD_FS_PACK_SIZE : (n - off));
        if (!wait_ep3_free()) return;
        NVIC_DisableIRQ(USBFS_IRQn);
        USBFS_Endp_DataUp(DEF_UEP3, &tx_line[off], k, DEF_UEP_CPY_LOAD);
        NVIC_EnableIRQ(USBFS_IRQn);
        off += k;
        last = k;
    }
    if (last == DEF_USBD_FS_PACK_SIZE && wait_ep3_free()) {
        NVIC_DisableIRQ(USBFS_IRQn);
        USBFS_Endp_DataUp(DEF_UEP3, tx_line, 0, DEF_UEP_CPY_LOAD);
        NVIC_EnableIRQ(USBFS_IRQn);
    }
}

#include "fmdprog_core.h"

/* ---- USB CDC receive: packets land in UART2_Tx_Buf (see cdc_bridge.c) ---- */
static void cdc_poll_rx(void)
{
    uint8_t pkt[DEF_USBD_FS_PACK_SIZE];
    uint16_t len;

    if (Uart.Tx_RemainNum == 0) return;
    len = Uart.Tx_PackLen[Uart.Tx_DealNum];
    if (len > sizeof pkt) len = sizeof pkt;
    memcpy(pkt, &UART2_Tx_Buf[Uart.Tx_DealNum * DEF_USB_FS_PACK_LEN], len);

    NVIC_DisableIRQ(USBFS_IRQn);
    Uart.Tx_PackLen[Uart.Tx_DealNum] = 0;
    Uart.Tx_DealNum++;
    if (Uart.Tx_DealNum >= DEF_UARTx_TX_BUF_NUM_MAX) Uart.Tx_DealNum = 0;
    Uart.Tx_RemainNum--;
    if (Uart.USB_Down_StopFlag && Uart.Tx_RemainNum < 2) {        /* resume host->device flow */
        USBFSD->UEP2_CTRL_H = (USBFSD->UEP2_CTRL_H & ~USBFS_UEP_R_RES_MASK) | USBFS_UEP_R_RES_ACK;
        Uart.USB_Down_StopFlag = 0;
    }
    NVIC_EnableIRQ(USBFS_IRQn);

    for (uint16_t i = 0; i < len; i++) fp_feed(pkt[i]);
}

int main(void)
{
    NVIC_PriorityGroupConfig(NVIC_PriorityGroup_1);
    SystemCoreClockUpdate();
    Delay_Init();

    RCC_APB2PeriphClockCmd(RCC_APB2Periph_GPIOA, ENABLE);
    PIN_HI(VEN_PIN);                 /* target off before the pins become outputs */
    PIN_LO(DIS_PIN);
    pin_cfg(CLK_PIN, CFG_OUT_PP);
    pin_cfg(DAT_PIN, CFG_OUT_PP);
    pin_cfg(VEN_PIN, CFG_OUT_PP);
    pin_cfg(DIS_PIN, CFG_OUT_PP);
    pin_cfg(LED_PIN, CFG_OUT_PP);
    fp_init();

    UART2_ParaInit(1);               /* CDC buffer bookkeeping (cdc_bridge.c) */
    USBFS_RCC_Init();
    USBFS_Device_Init(ENABLE, PWR_VDD_SupplyVoltage());

    while (1) {
        cdc_poll_rx();
    }
}
