; _gptrput3(ptr W:STK00:STK01, value MSB-first from STK02). Writes to code space are ignored.
        include "rt.inc"
        global  __gptrput3
rt_gput3 code
__gptrput3:
        iorlw   0
        btfss   ZF
        return
        movf    STK01, W
        movwf   FSR
        movf    STK04, W
        movwf   INDF
        incf    FSR, F
        movf    STK03, W
        movwf   INDF
        incf    FSR, F
        movf    STK02, W
        movwf   INDF
        return
        end
