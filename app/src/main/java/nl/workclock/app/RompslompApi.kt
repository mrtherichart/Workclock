package nl.workclock.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Stores the personal Rompslomp API token encrypted with an Android Keystore AES key. */
object RompslompCredentials {
    private const val PREFS = "rompslomp_secure"
    private const val TOKEN_KEY = "api_token"
    private const val KEY_ALIAS = "nl.workclock.app.rompslomp-token"
    private const val IV_LENGTH = 12

    @Synchronized
    fun save(context: Context, token: String): Boolean {
        val clean = token.trim()
        if (clean.length !in 16..4096) return false
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, secretKey())
            val encrypted = cipher.doFinal(clean.toByteArray(Charsets.UTF_8))
            val combined = cipher.iv + encrypted
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(TOKEN_KEY, Base64.encodeToString(combined, Base64.NO_WRAP))
                .apply()
            true
        } catch (_: Exception) {
            false
        }
    }

    @Synchronized
    fun read(context: Context): String? {
        val encoded = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getString(TOKEN_KEY, null) ?: return null
        return try {
            val combined = Base64.decode(encoded, Base64.NO_WRAP)
            if (combined.size <= IV_LENGTH + 16) return null
            val iv = combined.copyOfRange(0, IV_LENGTH)
            val encrypted = combined.copyOfRange(IV_LENGTH, combined.size)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(encrypted), Charsets.UTF_8)
        } catch (_: Exception) {
            null
        }
    }

    fun hasToken(context: Context): Boolean = !read(context).isNullOrBlank()

    @Synchronized
    fun clear(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .remove(TOKEN_KEY).apply()
        try {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            if (store.containsAlias(KEY_ALIAS)) store.deleteEntry(KEY_ALIAS)
        } catch (_: Exception) { }
    }

    private fun secretKey(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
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

/** Narrow HTTP client: WorkClock only talks to the documented Rompslomp resources it needs. */
object RompslompApi {
    private const val BASE_URL = "https://api.rompslomp.nl"
    private const val MAX_RESPONSE_CHARS = 4_000_000
    private val http = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(22, TimeUnit.SECONDS)
        .callTimeout(35, TimeUnit.SECONDS)
        .build()

    fun request(context: Context, method: String, path: String, bodyJson: String): JSONObject {
        val token = RompslompCredentials.read(context)
            ?: return failure(0, "No Rompslomp API token is saved on this device.")
        val verb = method.uppercase()
        if (verb !in setOf("GET", "POST", "PATCH")) {
            return failure(0, "Unsupported Rompslomp request method.")
        }
        if (!isAllowedPath(verb, path)) {
            return failure(0, "This Rompslomp API path is not allowed by WorkClock.")
        }
        if (bodyJson.length > 100_000) return failure(0, "The Rompslomp request is too large.")

        return try {
            val builder = Request.Builder()
                .url(BASE_URL + path)
                .header("Authorization", "Bearer $token")
                .header("Accept", "application/json")
            val requestBody = bodyJson.toRequestBody("application/json; charset=utf-8".toMediaType())
            when (verb) {
                "GET" -> builder.get()
                "POST" -> builder.post(requestBody)
                "PATCH" -> builder.patch(requestBody)
            }
            http.newCall(builder.build()).execute().use { response ->
                val status = response.code
                val responseText = response.body?.string().orEmpty()
                if (responseText.length > MAX_RESPONSE_CHARS) {
                    throw IllegalStateException("Rompslomp returned an unexpectedly large response.")
                }
                val parsed = try {
                    if (responseText.isBlank()) JSONObject() else JSONObject(responseText)
                } catch (_: Exception) {
                    JSONObject().put("raw", responseText.take(4000))
                }
                JSONObject()
                    .put("ok", response.isSuccessful)
                    .put("status", status)
                    .put("body", parsed)
                    .put("page", response.header("X-Page") ?: JSONObject.NULL)
                    .put("perPage", response.header("X-Per-Page") ?: JSONObject.NULL)
                    .put("total", response.header("X-Total") ?: JSONObject.NULL)
            }
        } catch (e: Exception) {
            failure(0, e.message ?: "Could not reach Rompslomp.")
        }
    }

    private fun isAllowedPath(method: String, path: String): Boolean {
        if (!path.startsWith("/api/v1/") || path.contains("..") || path.contains('#')) return false
        if (method == "GET" && path == "/api/v1/companies") return true
        if (method == "GET" && Regex(
                "^/api/v1/companies/[0-9]+/contacts\\?selection=customers(?:&page=[0-9]+)?(?:&per_page=[0-9]+)?$"
            ).matches(path)) return true
        if ((method == "POST" || method == "PATCH") && Regex(
                "^/api/v1/companies/[0-9]+/hours(?:/[0-9]+)?$"
            ).matches(path)) return true
        return false
    }

    private fun failure(status: Int, message: String) = JSONObject()
        .put("ok", false)
        .put("status", status)
        .put("body", JSONObject().put("error", JSONObject().put("message", message)))
}
