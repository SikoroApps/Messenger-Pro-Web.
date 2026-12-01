-keep class com.messengerpro.app.** { *; }
-keepclassmembers class * extends androidx.fragment.app.FragmentActivity {
    public void *(android.view.View);
}
-dontwarn okhttp3.**
-dontwarn okio.**
