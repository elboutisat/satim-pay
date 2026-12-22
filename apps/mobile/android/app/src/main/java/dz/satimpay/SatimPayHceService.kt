package dz.satimpay

import android.nfc.cardemulation.HostApduService
import android.os.Bundle

/**
 * Safe HCE stub.
 *
 * Production NFC payment requires an issuer/TSP-provisioned device token
 * (DPAN), limited-use keys and EMV cryptogram generation inside the
 * issuer's certified stack. Until that provisioning exists this service
 * must refuse every APDU instead of emulating a payment card.
 */
class SatimPayHceService : HostApduService() {
    override fun processCommandApdu(commandApdu: ByteArray?, extras: Bundle?): ByteArray {
        // 6A82 = file/application not found: no provisioned payment token.
        return byteArrayOf(0x6A, 0x82.toByte())
    }

    override fun onDeactivated(reason: Int) = Unit
}
