/*
 * cdc_bridge.c: replaces UART.c of WCH's SimulateCDC example.
 * WCH's USB stack (ch32x035_usbfs_device.c) stores host->device packets in UART2_Tx_Buf and keeps
 * its bookkeeping in `Uart`; it calls UART2_ParaInit() on bus reset and UART2_USB_Init() when the
 * host sets the line coding. Here those keep only the buffer logic: no UART, no DMA, no pins, so
 * PA2/PA3 stay free and nothing writes RAM behind the programmer's back. main.c drains the packets.
 */
#include "UART.h"

volatile UART_CTL Uart;
volatile uint32_t UARTx_Rx_DMACurCount;
volatile uint32_t UARTx_Rx_DMALastCount;
__attribute__((aligned(4))) uint8_t UART2_Tx_Buf[DEF_UARTx_TX_BUF_LEN];   /* host -> device packets */

void UART2_ParaInit(uint8_t mode)
{
    uint8_t i;
    Uart.Rx_LoadPtr = 0;
    Uart.Rx_DealPtr = 0;
    Uart.Rx_RemainLen = 0;
    Uart.Rx_TimeOut = 0;
    Uart.Rx_TimeOutMax = 30;
    Uart.Tx_LoadNum = 0;
    Uart.Tx_DealNum = 0;
    Uart.Tx_RemainNum = 0;
    for (i = 0; i < DEF_UARTx_TX_BUF_NUM_MAX; i++) Uart.Tx_PackLen[i] = 0;
    Uart.Tx_Flag = 0;
    Uart.Tx_CurPackLen = 0;
    Uart.Tx_CurPackPtr = 0;
    Uart.USB_Up_IngFlag = 0;
    Uart.USB_Up_TimeOut = 0;
    Uart.USB_Up_Pack0_Flag = 0;
    Uart.USB_Down_StopFlag = 0;
    UARTx_Rx_DMACurCount = 0;
    UARTx_Rx_DMALastCount = 0;
    if (mode) {
        Uart.Com_Cfg[0] = (uint8_t)(DEF_UARTx_BAUDRATE);
        Uart.Com_Cfg[1] = (uint8_t)(DEF_UARTx_BAUDRATE >> 8);
        Uart.Com_Cfg[2] = (uint8_t)(DEF_UARTx_BAUDRATE >> 16);
        Uart.Com_Cfg[3] = (uint8_t)(DEF_UARTx_BAUDRATE >> 24);
        Uart.Com_Cfg[4] = DEF_UARTx_STOPBIT;
        Uart.Com_Cfg[5] = DEF_UARTx_PARITY;
        Uart.Com_Cfg[6] = DEF_UARTx_DATABIT;
        Uart.Com_Cfg[7] = DEF_UARTx_RX_TIMEOUT;
    }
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
