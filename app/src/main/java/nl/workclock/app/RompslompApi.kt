package nl.workclock.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.UserNotAuthenticatedException
import android.util.Base64
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.InvalidKeyException
import java.security.KeyStore
import java.security.ProviderException
import java.security.UnrecoverableKeyException
import java.util.concurrent.Executors
import javax.crypto.AEADBadTagException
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

        const val SAVE_OK = "OK"
        const val SAVE_EMPTY = "RSP-001"
        const val SAVE_FORMAT = "RSP-002"
        const val SAVE_KEYSTORE_UNAVAILABLE = "RSP-101"
        const val SAVE_KEY_CREATE_FAILED = "RSP-102"
        const val SAVE_KEY_INVALIDATED = "RSP-103"
        const val SAVE_UNLOCK_REQUIRED = "RSP-104"
        const val SAVE_KEY_UNAVAILABLE = "RSP-105"
        const val SAVE_ENCRYPTION_UNAVAILABLE = "RSP-106"
        const val SAVE_ENCRYPTION_FAILED = "RSP-107"
        const val SAVE_STORAGE_FAILED = "RSP-108"
        const val SAVE_VERIFY_FAILED = "RSP-109"
        const val SAVE_STORED_DATA_UNREADABLE = "RSP-110"
        const val SAVE_UNEXPECTED = "RSP-199"
    }

    private data class TokenReadResult(val token: String? = null, val errorCode: String? = null)

    @Synchronized
    fun hasToken(): Boolean = readTokenResult().token != null

    /** Returns SAVE_OK or a stable, user-displayable error code. Never returns token data. */
    @Synchronized
    fun saveToken(rawToken: String): String {
        val token = rawToken.trim()
        if (token.isEmpty()) return SAVE_EMPTY
        if (token.length > 4096 || token.any { it.isWhitespace() }) return SAVE_FORMAT

        val keyStore = try {
            loadKeyStore()
        } catch (_: Exception) {
            return SAVE_KEYSTORE_UNAVAILABLE
        }

        val existingKey = try {
            keyStore.getKey(KEY_ALIAS, null) as? SecretKey
        } catch (error: Exception) {
            return keyErrorCode(error)
        }
        val key = existingKey ?: try {
            createSecretKey()
        } catch (_: Exception) {
            return SAVE_KEY_CREATE_FAILED
        }

        val cipher = try {
            Cipher.getInstance("AES/GCM/NoPadding")
        } catch (_: Exception) {
            return SAVE_ENCRYPTION_UNAVAILABLE
        }

        try {
            cipher.init(Cipher.ENCRYPT_MODE, key)
        } catch (error: Exception) {
            return keyErrorCode(error)
        }

        val encrypted = try {
            cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        } catch (_: Exception) {
            return SAVE_ENCRYPTION_FAILED
        }

        val persisted = try {
            preferences.edit()
                .putString("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
                .putString("ciphertext", Base64.encodeToString(encrypted, Base64.NO_WRAP))
                .commit()
        } catch (_: Exception) {
            false
        }
        if (!persisted) return SAVE_STORAGE_FAILED

        val verification = readTokenResult()
        if (verification.token != token) return verification.errorCode ?: SAVE_VERIFY_FAILED
        return SAVE_OK
    }

    @Synchronized
    fun clearToken() {
        preferences.edit().clear().commit()
        try {
            loadKeyStore().deleteEntry(KEY_ALIAS)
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
                val token = readTokenResult().token ?: throw IllegalStateException("No Rompslomp API token is saved.")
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

    /** Reading never creates a replacement key: missing/corrupt key material stays distinguishable. */
    @Synchronized
    private fun readTokenResult(): TokenReadResult {
        val ivValue = try { preferences.getString("iv", null) } catch (_: Exception) { return TokenReadResult(errorCode = SAVE_STORED_DATA_UNREADABLE) }
        val cipherValue = try { preferences.getString("ciphertext", null) } catch (_: Exception) { return TokenReadResult(errorCode = SAVE_STORED_DATA_UNREADABLE) }
        if (ivValue == null && cipherValue == null) return TokenReadResult()
        if (ivValue == null || cipherValue == null) return TokenReadResult(errorCode = SAVE_STORED_DATA_UNREADABLE)

        val keyStore = try {
            loadKeyStore()
        } catch (_: Exception) {
            return TokenReadResult(errorCode = SAVE_KEYSTORE_UNAVAILABLE)
        }
        val key = try {
            keyStore.getKey(KEY_ALIAS, null) as? SecretKey
        } catch (error: Exception) {
            return TokenReadResult(errorCode = keyErrorCode(error))
        } ?: return TokenReadResult(errorCode = SAVE_STORED_DATA_UNREADABLE)

        val iv: ByteArray
        val encrypted: ByteArray
        try {
            iv = Base64.decode(ivValue, Base64.NO_WRAP)
            encrypted = Base64.decode(cipherValue, Base64.NO_WRAP)
        } catch (_: Exception) {
            return TokenReadResult(errorCode = SAVE_STORED_DATA_UNREADABLE)
        }
        val cipher = try {
            Cipher.getInstance("AES/GCM/NoPadding")
        } catch (_: Exception) {
            return TokenReadResult(errorCode = SAVE_ENCRYPTION_UNAVAILABLE)
        }
        try {
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
        } catch (error: Exception) {
            return TokenReadResult(errorCode = keyErrorCode(error))
        }
        return try {
            TokenReadResult(token = String(cipher.doFinal(encrypted), Charsets.UTF_8))
        } catch (_: AEADBadTagException) {
            TokenReadResult(errorCode = SAVE_STORED_DATA_UNREADABLE)
        } catch (_: Exception) {
            TokenReadResult(errorCode = SAVE_STORED_DATA_UNREADABLE)
        }
    }

    private fun loadKeyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun createSecretKey(): SecretKey {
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

    private fun keyErrorCode(error: Throwable): String = when {
        hasCause<KeyPermanentlyInvalidatedException>(error) -> SAVE_KEY_INVALIDATED
        hasCause<UserNotAuthenticatedException>(error) -> SAVE_UNLOCK_REQUIRED
        hasCause<UnrecoverableKeyException>(error) || hasCause<InvalidKeyException>(error) -> SAVE_KEY_UNAVAILABLE
        hasCause<SecurityException>(error) || hasCause<ProviderException>(error) -> SAVE_KEYSTORE_UNAVAILABLE
        else -> SAVE_KEY_UNAVAILABLE
    }

    private inline fun <reified T : Throwable> hasCause(error: Throwable): Boolean {
        var current: Throwable? = error
        while (current != null) {
            if (current is T) return true
            current = current.cause
        }
        return false
    }
}