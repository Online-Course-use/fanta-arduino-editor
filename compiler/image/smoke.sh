#!/bin/sh
set -eu

if [ "${1:-}" = --check-permissions ]; then
  fixture=/etc/fanta-image-check
  test "$(id -u)" = 1000 && test "$(id -G)" = 1000 || exit 20
  grep -Eq '^NoNewPrivs:[[:space:]]+1$' /proc/self/status || exit 21
  grep -Eq '^CapEff:[[:space:]]+0+$' /proc/self/status || exit 21
  for path in /etc /etc/hosts /etc/hostname /etc/resolv.conf "$fixture" "$fixture/FantaPublicFixture.h" "$fixture/FantaPrivateFixture.h"; do
    test -e "$path" || exit 22
    test ! -w "$path" || exit 23
  done
  test -r "$fixture/FantaPublicFixture.h" || exit 24
  test -f "$fixture/FantaPrivateFixture.h" && test ! -r "$fixture/FantaPrivateFixture.h" || exit 24
  for include in /work/toolchain/packages/arduino/tools/avr-gcc/*/avr/include; do
    test "$include/FantaPublicFixture.h" -ef "$fixture/FantaPublicFixture.h" || exit 25
    test "$include/FantaPrivateFixture.h" -ef "$fixture/FantaPrivateFixture.h" || exit 25
  done
  exit 0
fi

# Use the same curl options in the release container and the acceptance Sandbox.
observe_curl() {
  label=$1
  shift
  code=0
  summary=$(curl --disable --silent --head --output /dev/null --connect-timeout 1 --max-time 1 \
    --write-out '%{time_connect}|%{num_connects}|%{remote_ip}' "$@") || code=$?
  printf 'image-curl %s exit=%s time_connect|num_connects|remote_ip=[%s]\n' "$label" "$code" "$summary"
}
if [ "${1:-}" = --observe-deny-all ]; then
  curl --version | head -n 1
  observe_curl arduino https://downloads.arduino.cc/
  observe_curl direct --noproxy '*' https://1.1.1.1/
  exit 0
fi

/usr/local/bin/arduino-sandbox --check-permissions
"$0" --observe-deny-all
test -w /work
test -w /work/sketchbook/libraries
test -s /work/toolchain/package_index.json
test -s /work/toolchain/library_index.json
test -n "$(find /work/cache/cores -type f -name core.a -readable -print -quit)"

arduino-cli version | awk -v wanted="$ARDUINO_CLI_VERSION" '
  $1 == "arduino-cli" && $2 == "Version:" && $3 == wanted { found = 1 }
  END { exit !found }
'
arduino-cli core list | awk -v wanted="$ARDUINO_AVR_VERSION" '
  $1 == "arduino:avr" && $2 == wanted { found = 1 }
  END { exit !found }
'

scratch="$(mktemp -d /work/smoke.XXXXXX)"
trap 'rm -rf -- "$scratch"' EXIT

mkdir -p "$scratch/Pulse"
printf '%s\n' '#include <FantaPublicFixture.h>' '#include <FantaOfflineFixture.h>' '#include <FantaPermissionFixture.h>' \
  'static_assert(FANTA_IMAGE_POLICY_REVISION == 1 && FANTA_OFFLINE_CHECK_REVISION == 1 && FANTA_PERMISSION_CHECK_REVISION == 1, "fixture");' \
  'void setup() {}' 'void loop() { delay(17); }' > "$scratch/Pulse/Pulse.ino"
if ! CPLUS_INCLUDE_PATH=/usr/local/share/arduino-avr/offline-proof:/usr/local/share/arduino-avr/permission-proof arduino-sandbox compile --fqbn arduino:avr:uno --warnings all --verbose \
  --output-dir "$scratch/out/Pulse" "$scratch/Pulse" >"$scratch/pulse.log" 2>&1; then
  cat "$scratch/pulse.log" >&2
  exit 1
fi
test -s "$scratch/out/Pulse/Pulse.ino.hex"
grep -F 'Using precompiled core:' "$scratch/pulse.log"

# The protected fixture and the opt-in network receipt must both be unavailable
# on the default search path. An unrelated compiler failure is not evidence.
for header in FantaPrivateFixture FantaOfflineFixture; do
  mkdir -p "$scratch/$header"
  printf '#include <%s.h>\nvoid setup() {}\nvoid loop() {}\n' "$header" > "$scratch/$header/$header.ino"
  if arduino-cli compile --fqbn arduino:avr:uno "$scratch/$header" > "$scratch/negative.log" 2>&1; then
    printf 'Unexpectedly compiled %s\n' "$header" >&2
    exit 1
  fi
  case "$header" in
    FantaPrivateFixture) reason='Permission denied' ;;
    FantaOfflineFixture) reason='No such file or directory' ;;
  esac
  grep -Fq "$header.h: $reason" "$scratch/negative.log"
done

for board in uno nano leonardo; do
  out="$scratch/out/$board/Blink"
  if ! arduino-cli compile --fqbn "arduino:avr:$board" --warnings default --verbose \
    --output-dir "$out" /usr/local/share/arduino-avr/Blink > "$scratch/$board-blink.log" 2>&1; then
    cat "$scratch/$board-blink.log" >&2
    exit 1
  fi
  test -s "$out/Blink.ino.hex"
  printf '%s Blink: ' "$board"
  grep -F 'Using precompiled core:' "$scratch/$board-blink.log"
done

example() {
  case "$1" in
    Servo.h)
      cat <<'INO'
Servo motor;
void setup() { motor.attach(9); motor.write(90); }
void loop() {}
INO
      ;;
    Stepper.h)
      cat <<'INO'
Stepper motor(200, 8, 9, 10, 11);
void setup() { motor.setSpeed(60); }
void loop() { motor.step(1); }
INO
      ;;
    LiquidCrystal.h)
      cat <<'INO'
LiquidCrystal lcd(12, 11, 5, 4, 3, 2);
void setup() { lcd.begin(16, 2); lcd.print("Fanta"); }
void loop() {}
INO
      ;;
    LiquidCrystal_I2C.h)
      cat <<'INO'
LiquidCrystal_I2C lcd(0x27, 16, 2);
void setup() { lcd.init(); lcd.backlight(); lcd.print("Fanta"); }
void loop() {}
INO
      ;;
    DHT.h)
      cat <<'INO'
DHT sensor(2, DHT11);
void setup() { sensor.begin(); Serial.begin(9600); }
void loop() { Serial.println(sensor.readHumidity()); delay(2000); }
INO
      ;;
    Adafruit_Sensor.h)
      cat <<'INO'
sensors_event_t event = {};
void setup() { Serial.begin(9600); event.type = SENSOR_TYPE_LIGHT; Serial.println(event.type); }
void loop() {}
INO
      ;;
    Adafruit_NeoPixel.h)
      cat <<'INO'
Adafruit_NeoPixel pixels(1, 6, NEO_GRB + NEO_KHZ800);
void setup() { pixels.begin(); pixels.setPixelColor(0, pixels.Color(8, 0, 0)); pixels.show(); }
void loop() {}
INO
      ;;
    LedControl.h)
      cat <<'INO'
LedControl display(12, 11, 10, 1);
void setup() { display.shutdown(0, false); display.setLed(0, 0, 0, true); }
void loop() {}
INO
      ;;
    NewPing.h)
      cat <<'INO'
NewPing sonar(12, 11, 100);
void setup() { Serial.begin(9600); }
void loop() { Serial.println(sonar.ping_cm()); delay(50); }
INO
      ;;
    IRremote.hpp)
      cat <<'INO'
void setup() { IrReceiver.begin(2, false); }
void loop() { if (IrReceiver.decode()) IrReceiver.resume(); }
INO
      ;;
    Keyboard.h)
      cat <<'INO'
void setup() { Keyboard.begin(); }
void loop() {}
INO
      ;;
    Mouse.h)
      cat <<'INO'
void setup() { Mouse.begin(); }
void loop() {}
INO
      ;;
    Wire.h)           printf '%s\n' 'void setup() { Wire.begin(); }' 'void loop() {}' ;;
    SPI.h)            printf '%s\n' 'void setup() { SPI.begin(); }' 'void loop() {}' ;;
    EEPROM.h)         printf '%s\n' 'void setup() { (void)EEPROM.read(0); }' 'void loop() {}' ;;
    SoftwareSerial.h) printf '%s\n' 'SoftwareSerial port(8, 9);' 'void setup() { port.begin(9600); }' 'void loop() {}' ;;
    Adafruit_I2CDevice.h)
      cat <<'INO'
Adafruit_I2CDevice device(0x3C); void setup() { device.begin(); } void loop() {}
INO
      ;;
    Adafruit_GFX.h)
      cat <<'INO'
GFXcanvas1 canvas(16, 16); void setup() { canvas.drawLine(0, 0, 15, 15, 1); canvas.print("F"); } void loop() {}
INO
      ;;
    MCUFRIEND_kbv.h)
      cat <<'INO'
MCUFRIEND_kbv tft; void setup() { tft.begin(tft.readID()); tft.fillScreen(0x0000); tft.setCursor(0, 0); tft.print("Fanta"); } void loop() {}
INO
      ;;
    *) printf 'No smoke sketch for %s\n' "$1" >&2; exit 1 ;;
  esac
}

compile_library() {
  library=$1
  version=$2
  header=$3
  sketch="$(basename "$header" | cut -d. -f1)"
  src="$scratch/src/$sketch"
  mkdir -p "$src"
  {
    printf '#include <%s>\n' "$header"
    example "$header"
  } > "$src/$sketch.ino"

  for board in uno nano leonardo; do
    case "$board:$header" in
      uno:Keyboard.h|uno:Mouse.h|nano:Keyboard.h|nano:Mouse.h) expect_rejection=true ;;
      *) expect_rejection=false ;;
    esac
    out="$scratch/out/$board/$sketch"
    log="$scratch/$board-$sketch.log"
    printf 'Compiling %s %s on %s\n' "$library" "$version" "$board"
    if arduino-cli compile --fqbn "arduino:avr:$board" --warnings default \
      --output-dir "$out" "$src" > "$log" 2>&1; then
      if [ "$expect_rejection" = true ]; then
        printf '%s: %s unexpectedly compiled\n' "$board" "$library" >> "$failures"
      elif [ ! -s "$out/$sketch.ino.hex" ]; then
        printf '%s: %s missing HEX\n' "$board" "$library" >> "$failures"
      fi
    elif [ "$expect_rejection" = true ] &&
      grep -Eq "error:.*$library.*(not declared|does not name a type)" "$log"; then
      printf '%s: %s rejected as expected\n' "$board" "$library"
    else
      cat "$log" >&2
      printf '%s: %s compile failed\n' "$board" "$library" >> "$failures"
    fi
  done
}

failures="$scratch/library-failures"
touch "$failures"
while IFS='|' read -r library version header; do
  if ! awk -v name="$library" -v wanted="$version" '
    FNR == 1 { has_name = has_version = 0 }
    { sub(/\r$/, ""); sub(/[[:space:]]+$/, "") }
    $0 == "name=" name { has_name = 1 }
    $0 == "version=" wanted { has_version = 1 }
    has_name && has_version { found = 1 }
    END { exit !found }
  ' /work/sketchbook/libraries/*/library.properties; then
    printf 'Version mismatch for %s, expected %s\n' "$library" "$version" >&2
    exit 1
  fi
  compile_library "$library" "$version" "$header"
done < /usr/local/share/arduino-avr/libraries.txt
for builtin in Wire SPI EEPROM SoftwareSerial; do
  compile_library "$builtin" "AVR core $ARDUINO_AVR_VERSION" "$builtin.h"
done

if [ -s "$failures" ]; then
  printf 'Library smoke failures by board:\n' >&2
  cat "$failures" >&2
  exit 1
fi
