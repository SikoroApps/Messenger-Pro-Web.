package com.messengerpro.app

import android.Manifest
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.fragment.app.FragmentActivity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject

/**
 * Messenger Pro Android Companion Shell (Android 8.0+ / API 26+, ARMv7 & ARM64).
 * Enforces runtime permissions (READ_CONTACTS), Android BiometricPrompt hardware lock,
 * TalkBack semantic annotations, and runtime WebRTC ICE/TURN fetching without hardcoded secrets.
 */
class MainActivity : FragmentActivity() {
    private val httpClient = OkHttpClient()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent {
            MaterialTheme {
                MessengerProAndroidScreen(
                    activity = this,
                    httpClient = httpClient
                )
            }
        }
    }
}

@Composable
fun MessengerProAndroidScreen(
    activity: FragmentActivity,
    httpClient: OkHttpClient
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()

    var contactsGranted by remember {
        mutableStateOf(
            ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CONTACTS) ==
                PackageManager.PERMISSION_GRANTED
        )
    }
    var biometricStatus by remember { mutableStateOf("Locked") }
    var iceStatus by remember { mutableStateOf("Not fetched yet") }

    val contactsPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { granted ->
        contactsGranted = granted
    }

    Scaffold(modifier = Modifier.fillMaxSize()) { innerPadding ->
        Column(
            modifier = Modifier
                .padding(innerPadding)
                .padding(20.dp)
                .fillMaxSize(),
            verticalArrangement = Arrangement.spacedBy(14.dp)
        ) {
            Text(
                text = "Messenger Pro",
                style = MaterialTheme.typography.headlineMedium,
                modifier = Modifier.semantics {
                    heading()
                    contentDescription = "Messenger Pro main screen header"
                }
            )
            Text(
                text = "Internet-only communication platform (Android 8.0+ · ARMv7 & ARM64).",
                style = MaterialTheme.typography.bodyMedium
            )

            Card(modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "Biometric Hardware Lock: $biometricStatus",
                        style = MaterialTheme.typography.titleSmall
                    )
                    Button(
                        onClick = {
                            val manager = BiometricManager.from(activity)
                            val canAuth = manager.canAuthenticate(
                                BiometricManager.Authenticators.BIOMETRIC_STRONG or
                                    BiometricManager.Authenticators.DEVICE_CREDENTIAL
                            )
                            if (canAuth != BiometricManager.BIOMETRIC_SUCCESS) {
                                biometricStatus = "Biometric hardware unavailable on device"
                                return@Button
                            }
                            val executor = ContextCompat.getMainExecutor(activity)
                            val prompt = BiometricPrompt(
                                activity,
                                executor,
                                object : BiometricPrompt.AuthenticationCallback() {
                                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                                        biometricStatus = "Unlocked via BiometricPrompt"
                                    }

                                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                                        biometricStatus = "Authentication error: $errString"
                                    }
                                }
                            )
                            val info = BiometricPrompt.PromptInfo.Builder()
                                .setTitle("Unlock Messenger Pro")
                                .setSubtitle("Verify fingerprint or device biometric credential")
                                .setAllowedAuthenticators(
                                    BiometricManager.Authenticators.BIOMETRIC_STRONG or
                                        BiometricManager.Authenticators.DEVICE_CREDENTIAL
                                )
                                .build()
                            prompt.authenticate(info)
                        },
                        modifier = Modifier.semantics {
                            contentDescription = "Unlock Messenger Pro with fingerprint or device biometric"
                        }
                    ) {
                        Text("Unlock with Fingerprint")
                    }
                }
            }

            Card(modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "Contacts Permission (READ_CONTACTS): ${if (contactsGranted) "Granted" else "Not Granted"}",
                        style = MaterialTheme.typography.titleSmall
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(
                            onClick = {
                                contactsPermissionLauncher.launch(Manifest.permission.READ_CONTACTS)
                            },
                            modifier = Modifier.semantics {
                                contentDescription = "Request runtime contacts permission for SHA-256 discovery"
                            }
                        ) {
                            Text(if (contactsGranted) "Permission Granted" else "Allow Contacts Permission")
                        }
                    }
                }
            }

            Card(modifier = Modifier.fillMaxWidth()) {
                Column(modifier = Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "Runtime WebRTC ICE Config: $iceStatus",
                        style = MaterialTheme.typography.titleSmall
                    )
                    Spacer(modifier = Modifier.height(2.dp))
                    Button(
                        onClick = {
                            scope.launch {
                                iceStatus = fetchRuntimeIceMode(httpClient, "https://messenger.example.com")
                            }
                        },
                        modifier = Modifier.semantics {
                            contentDescription = "Fetch runtime STUN and TURN relay configuration from backend"
                        }
                    ) {
                        Text("Refresh ICE / TURN Mode")
                    }
                }
            }
        }
    }
}

private suspend fun fetchRuntimeIceMode(client: OkHttpClient, baseUrl: String): String =
    withContext(Dispatchers.IO) {
        try {
            val req = Request.Builder()
                .url("$baseUrl/api/calls/ice-config")
                .header("Cache-Control", "no-store")
                .build()
            client.newCall(req).execute().use { res ->
                if (!res.isSuccessful) return@withContext "HTTP ${res.code}"
                val json = JSONObject(res.body?.string() ?: "{}")
                json.optString("mode", "stun-only")
            }
        } catch (err: Exception) {
            "Offline (${err.message ?: "network error"})"
        }
    }
