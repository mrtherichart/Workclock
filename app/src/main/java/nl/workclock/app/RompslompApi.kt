package nl.workclock.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Personal Rompslomp API token storage and the small, fixed-host API transport used by WorkClock. */
class RompslompApi(
    context: Context,
    private val onResponse: (requestId: String, status: Int, response: String, error: String?) -> Unit
) {
    private val appContext = context.applicationContext
    private val preferences = appContext.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
    private val executor = Executors.newSingleThreadExecutor()

    companion object {
        private const val PREFERENCES = "workclock_rompslomp_secrets"
        private const val KEY_ALIAS = "workclock.rompslomp.api-token.v1"
        private const val BASE_URL = "https://api.rompslomp.nl"
        private const val MAX_BODY_BYTES = 2 * 1024 * 1024
    }

    @Synchronized
    fun hasToken(): Boolean = readToken() != null

    @Synchronized
    fun saveToken(rawToken: String): Boolean {
        val token = rawToken.trim()
        // Do not guess a minimum token length: let Rompslomp validate the credential.
        if (token.isEmpty() || token.length > 4096 || token.any { it.isWhitespace() }) return false
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, secretKey())
            val encrypted = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
            val persisted = preferences.edit()
                .putString("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
                .putString("ciphertext", Base64.encodeToString(encrypted, Base64.NO_WRAP))
                .commit()
            // A successful encryption is not enough: verify durable storage and decryption
            // before telling the UI it is safe to clear the pasted token.
            persisted && readToken() == token
        } catch (_: Exception) {
            false
        }
    }

    @Synchronized
    fun clearToken() {
        preferences.edit().clear().commit()
        try {
            KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(KEY_ALIAS)
        } catch (_: Exception) {
            // Clearing the stored ciphertext is sufficient to disconnect if key deletion fails.
        }
    }

    fun shutdown() {
        executor.shutdown()
    }

    fun request(requestId: String, method: String, path: String, body: String) {
        val id = requestId.take(100)
        val verb = method.uppercase()
        if (id.isBlank() || verb !in setOf("GET", "POST") ||
            !Regex("^/api/v1/companies(?:/|\\?|$)").containsMatchIn(path) || path.contains("..") ||
            path.contains("://") || path.contains('\\') || path.length > 2000 || body.length > 250_000) {
            onResponse(id, 0, "", "Unsupported or invalid Rompslomp API request.")
            return
        }
        executor.execute {
            var connection: HttpURLConnection? = null
            try {
                val token = readToken() ?: throw IllegalStateException("No Rompslomp API token is saved.")
                connection = (URL(BASE_URL + path).openConnection() as HttpURLConnection).apply {
                    requestMethod = verb
                    connectTimeout = 20_000
                    readTimeout = 30_000
                    useCaches = false
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Accept", "application/json")
                    if (verb == "POST") {
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    }
                }
                if (verb == "POST") {
                    connection.outputStream.use { output -> output.write(body.toByteArray(Charsets.UTF_8)) }
                }
                val status = connection.responseCode
                val stream = if (status >= 400) connection.errorStream else connection.inputStream
                val response = stream?.use { input ->
                    val output = ByteArrayOutputStream()
                    val buffer = ByteArray(8192)
                    var total = 0
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        total += count
                        if (total > MAX_BODY_BYTES) throw IOException("Rompslomp response was too large.")
                        output.write(buffer, 0, count)
                    }
                    output.toString(Charsets.UTF_8.name())
                } ?: ""
                onResponse(id, status, response, null)
            } catch (error: Exception) {
                onResponse(id, 0, "", error.message ?: "Rompslomp request failed.")
            } finally {
                connection?.disconnect()
            }
        }
    }

    @Synchronized
    private fun readToken(): String? {
        val ivValue = preferences.getString("iv", null) ?: return null
        val cipherValue = preferences.getString("ciphertext", null) ?: return null
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(
                Cipher.DECRYPT_MODE,
                secretKey(),
                GCMParameterSpec(128, Base64.decode(ivValue, Base64.NO_WRAP))
            )
            String(cipher.doFinal(Base64.decode(cipherValue, Base64.NO_WRAP)), Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    @Synchronized
    private fun secretKey(): SecretKey {
        val keyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (keyStore.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build()
        )
        return generator.generateKey()
    }
}