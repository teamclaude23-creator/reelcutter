#!/bin/bash
set -x
mkdir -p test-out
adb install -r dist/ReelCutter.apk
adb reverse tcp:8000 tcp:8000
python3 test/cors_server.py test >/dev/null 2>&1 &
adb shell am start -n com.reelcutter.app/.MainActivity
sleep 15
adb push test/fatiha_short.mp4 /sdcard/Android/data/com.reelcutter.app/files/episode.mp4
PID=$(adb shell pidof com.reelcutter.app | tr -d '\r')
adb forward tcp:9222 localabstract:webview_devtools_remote_$PID
python3 test/android_smoke.py; RC=$?
adb exec-out screencap -p > test-out/android_final.png
adb shell ls -la /sdcard/Movies/ReelCutter/ | tee test-out/android_files.txt
adb logcat -d -s chromium:V | tail -200 > test-out/android_logcat.txt
exit $RC
