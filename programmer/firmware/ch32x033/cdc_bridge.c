/*
 * cdc_bridge.c: replaces UART.c of WCH's SimulateCDC example.
 * WCH's USB stack (ch32x035_usbfs_device.c) stores host->device packets in UART2_Tx_Buf and keeps
 * its bookkeeping in `Uart`; it calls UART2_ParaInit() on bus reset and UART2_USB_Init() when the
 * host sets the line coding. Here those keep only the buffer logic: no UART, no DMA, no pins, so
 * PA2/PA3 stay free and nothing writes RAM behind the programmer's back. main.c drains the packets.
 * Only the names and the struct layout come from WCH's UART.h (fetched at build time, not in this repo).
 */
#include "UART.h"
#include <string.h>

volatile UART_CTL Uart;
volatile uint32_t UARTx_Rx_DMACurCount;
volatile uint32_t UARTx_Rx_DMALastCount;
__attribute__((aligned(4))) uint8_t UART2_Tx_Buf[DEF_UARTx_TX_BUF_LEN];   /* host -> device packets */

/* Reset the packet bookkeeping. mode 0 (bus reset / new line coding) keeps the host's line coding,
 * mode 1 (power-up) loads the defaults from UART.h. Nothing else in `Uart` needs a non-zero value. */
void UART2_ParaInit(uint8_t mode)
{
    uint8_t cfg[sizeof Uart.Com_Cfg];
    const uint32_t baud = DEF_UARTx_BAUDRATE;

    memcpy(cfg, (const void *)Uart.Com_Cfg, sizeof cfg);
    memset((void *)&Uart, 0, sizeof Uart);
    UARTx_Rx_DMACurCount = UARTx_Rx_DMALastCount = 0;
    Uart.Rx_TimeOutMax = 30;                       /* reported as Com_Cfg[7] when the host asks */
    if (mode) {
        memcpy(cfg, &baud, 4);                     /* little-endian, as CDC line coding expects */
        cfg[4] = DEF_UARTx_STOPBIT;
        cfg[5] = DEF_UARTx_PARITY;
        cfg[6] = DEF_UARTx_DATABIT;
        cfg[7] = DEF_UARTx_RX_TIMEOUT;
    }
    memcpy((void *)Uart.Com_Cfg, cfg, sizeof cfg);
}

/* Host changed baud rate etc.: irrelevant for a USB-native device. Reset the buffers, resume RX. */
void UART2_USB_Init(void)
{
    UART2_ParaInit(0);
    USBFSD->UEP2_DMA = (uint32_t)(uint8_t *)&UART2_Tx_Buf[0];
    USBFSD->UEP2_CTRL_H &= ~USBFS_UEP_R_RES_MASK;
    USBFSD->UEP2_CTRL_H |= USBFS_UEP_R_RES_ACK;
}

/* Declared in UART.h; unused here. */
uint8_t RCC_Configuration(void) { return 0; }
void TIM3_Init(void) {}
void UART2_DataTx_Deal(void) {}
void UART2_DataRx_Deal(void) {}
