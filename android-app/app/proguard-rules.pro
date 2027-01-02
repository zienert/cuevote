# R8 rules for the release build. The libraries bring their own rules; this
# file only adds what they miss.

# Credential Manager finds its Google Play services provider by reflection.
-if class androidx.credentials.CredentialManager
-keep class androidx.credentials.playservices.** {
  *;
}
