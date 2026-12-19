package com.cuevote.wrapper

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.net.Uri
import android.os.Bundle
import android.provider.Settings
import android.view.LayoutInflater
import android.view.View
import android.view.ViewGroup
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import com.google.android.material.bottomsheet.BottomSheetBehavior
import com.google.android.material.bottomsheet.BottomSheetDialog
import com.google.android.material.bottomsheet.BottomSheetDialogFragment
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.zxing.BarcodeFormat
import com.journeyapps.barcodescanner.BarcodeCallback
import com.journeyapps.barcodescanner.BarcodeResult
import com.journeyapps.barcodescanner.DecoratedBarcodeView
import com.journeyapps.barcodescanner.DefaultDecoderFactory

class QRScannerBottomSheet : BottomSheetDialogFragment() {

    companion object {
        // journeyapps 4.3.0 doesn't expose this as a public constant. Confirmed
        // from the DefaultDecoderFactory bytecode: 0=regular, 1=inverted, 2=mixed.
        private const val SCAN_TYPE_MIXED = 2

        // How long the not-a-CueVote-link hint stays after the code leaves the frame.
        private const val NOT_CUEVOTE_HINT_MS = 3000L

        // Whether the person has once said no to the camera (cameraBlockedForGood).
        private const val PREFS = "cuevote_camera"
        private const val KEY_REFUSED_BEFORE = "refused_before"
    }

    interface QRScanListener {
        fun onScanComplete(url: String)
        fun onScanCancelled()
    }

    private lateinit var barcodeView: DecoratedBarcodeView
    private var listener: QRScanListener? = null

    // The decoder reports a code on every frame it sees it, so a CueVote link
    // goes to the activity once.
    private var delivered = false

    // The status line's own prompt, shown again after the hint.
    private var defaultStatus: CharSequence? = null
    private val restoreStatus = Runnable {
        defaultStatus?.let { barcodeView.statusView?.text = it }
    }

    private val requestPermissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { isGranted: Boolean ->
        if (isGranted) {
            rememberCameraRefused(false)
            barcodeView.resume()
            return@registerForActivityResult
        }
        val systemWouldAskAgain = shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)
        val refusedBefore = cameraRefusedBefore()
        if (systemWouldAskAgain) rememberCameraRefused(true)
        if (cameraBlockedForGood(systemWouldAskAgain, refusedBefore)) {
            // The system no longer asks: only the app settings can turn it back on.
            showCameraBlocked()
        } else {
            // A first "Don't allow", or the prompt closed with Back: the
            // next tap asks again.
            Toast.makeText(context, R.string.qr_camera_permission, Toast.LENGTH_LONG).show()
        }
        dismiss()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (activity is QRScanListener) {
            listener = activity as QRScanListener
        }
        // Transparent background for rounded corners to show
        setStyle(STYLE_NORMAL, R.style.TransparentBottomSheetDialog)
    }

    override fun onCreateView(
        inflater: LayoutInflater, container: ViewGroup?,
        savedInstanceState: Bundle?
    ): View? {
        // Inflate the layout for this fragment
        return inflater.inflate(R.layout.layout_qr_bottom_sheet, container, false)
    }

    override fun onViewCreated(view: View, savedInstanceState: Bundle?) {
        super.onViewCreated(view, savedInstanceState)

        barcodeView = view.findViewById(R.id.barcode_scanner)
        barcodeView.statusView?.let { status ->
            defaultStatus = status.text
            // Screen readers read the hint when it appears.
            status.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }

        // CueVote's share QR renders white-on-dark (inverted). SCAN_TYPE_MIXED
        // makes the decoder try both regular and inverted orientations so Android
        // matches iOS's native scanner behavior.
        barcodeView.barcodeView.decoderFactory = DefaultDecoderFactory(
            listOf(BarcodeFormat.QR_CODE),
            null,
            null,
            SCAN_TYPE_MIXED
        )

        // A CueVote link closes the sheet and opens in the app. Any other code
        // keeps the scanner open with a hint (cueVoteLinkFromQr).
        barcodeView.decodeContinuous(object : BarcodeCallback {
            override fun barcodeResult(result: BarcodeResult?) {
                val text = result?.text ?: return
                if (delivered) return
                val link = cueVoteLinkFromQr(text)
                if (link == null) {
                    showNotCueVote()
                    return
                }
                delivered = true
                listener?.onScanComplete(link)
                dismiss()
            }
            override fun possibleResultPoints(resultPoints: MutableList<com.google.zxing.ResultPoint>?) {}
        })

        // Permission Check
        if (ContextCompat.checkSelfPermission(requireContext(), Manifest.permission.CAMERA)
            == PackageManager.PERMISSION_GRANTED
        ) {
            if (cameraRefusedBefore()) rememberCameraRefused(false)
            barcodeView.resume()
        } else {
            // A "Don't allow" from before the app kept track of it counts too.
            if (shouldShowRequestPermissionRationale(Manifest.permission.CAMERA)) rememberCameraRefused(true)
            requestPermissionLauncher.launch(Manifest.permission.CAMERA)
        }
    }

    private fun cameraPrefs() = requireContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun cameraRefusedBefore() = cameraPrefs().getBoolean(KEY_REFUSED_BEFORE, false)

    private fun rememberCameraRefused(refused: Boolean) {
        cameraPrefs().edit { putBoolean(KEY_REFUSED_BEFORE, refused) }
    }

    // The hint replaces the status line's prompt while the code is in view and
    // for a moment after. The same text is not set again on every frame, so
    // a screen reader reads it once.
    private fun showNotCueVote() {
        val status = barcodeView.statusView ?: return
        val hint = getString(R.string.qr_not_cuevote)
        if (status.text.toString() != hint) status.text = hint
        status.removeCallbacks(restoreStatus)
        status.postDelayed(restoreStatus, NOT_CUEVOTE_HINT_MS)
    }

    // Shown on the activity, as the sheet closes.
    private fun showCameraBlocked() {
        val activity = activity ?: return
        MaterialAlertDialogBuilder(activity)
            .setTitle(R.string.qr_camera_blocked_title)
            .setMessage(R.string.qr_camera_blocked_message)
            .setPositiveButton(R.string.qr_open_settings) { _, _ -> openAppSettings(activity) }
            .setNegativeButton(android.R.string.cancel, null)
            .show()
    }

    private fun openAppSettings(activity: Activity) {
        val intent = Intent(
            Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", activity.packageName, null)
        )
        try {
            activity.startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            // No settings screen for apps on this device; nothing else to offer.
        }
    }

    override fun onStart() {
        super.onStart()
        val dialog = dialog as? BottomSheetDialog
        val bottomSheet = dialog?.findViewById<View>(com.google.android.material.R.id.design_bottom_sheet)
        
        bottomSheet?.let { sheet ->
            val behavior = BottomSheetBehavior.from(sheet)
            val displayMetrics = resources.displayMetrics
            val height = displayMetrics.heightPixels
            val orientation = resources.configuration.orientation
            
            // HEIGHT LOGIC: 80% Portrait, 85% Landscape
            val percent = if (orientation == Configuration.ORIENTATION_LANDSCAPE) 0.85 else 0.80
            val targetHeight = (height * percent).toInt()
            
            // Force Height
            val layoutParams = sheet.layoutParams
            layoutParams.height = targetHeight
            sheet.layoutParams = layoutParams
            
            behavior.state = BottomSheetBehavior.STATE_EXPANDED
            behavior.peekHeight = targetHeight
            
            // Allow Swipe Down to Dismiss
            behavior.isHideable = true
            behavior.skipCollapsed = true
        }
    }

    override fun onResume() {
        super.onResume()
        if (ContextCompat.checkSelfPermission(requireContext(), Manifest.permission.CAMERA)
            == PackageManager.PERMISSION_GRANTED
        ) {
            barcodeView.resume()
        }
    }

    override fun onPause() {
        super.onPause()
        barcodeView.pause()
    }

    override fun onDestroyView() {
        barcodeView.statusView?.removeCallbacks(restoreStatus)
        super.onDestroyView()
    }
}
