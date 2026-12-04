#!/bin/sh
set -eu

test "$(id -u)" -ne 0
test -w /work
test -w /work/sketchbook/libraries
test -s /work/toolchain/package_index.json
test -s /work/toolchain/library_index.json
test -n "$(find /work/cache/cores -type f -name core.a -readable -print -quit)"
curl --version > /dev/null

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
printf '%s\n' 'void setup() {}' 'void loop() { delay(17); }' > "$scratch/Pulse/Pulse.ino"
if ! arduino-cli compile --fqbn arduino:avr:uno --warnings all --verbose \
  --output-dir "$scratch/out/Pulse" "$scratch/Pulse" >"$scratch/pulse.log" 2>&1; then
  cat "$scratch/pulse.log" >&2
  exit 1
fi
test -s "$scratch/out/Pulse/Pulse.ino.hex"
grep -F 'Using precompiled core:' "$scratch/pulse.log"

arduino-cli compile --fqbn arduino:avr:uno --warnings default \
  --output-dir "$scratch/out/Blink" /usr/local/share/arduino-avr/Blink
test -s "$scratch/out/Blink/Blink.ino.hex"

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
    *) printf 'No smoke sketch for %s\n' "$1" >&2; exit 1 ;;
  esac
}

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

  sketch="$(basename "$header" | cut -d. -f1)"
  src="$scratch/src/$sketch"
  mkdir -p "$src"
  {
    printf '#include <%s>\n' "$header"
    example "$header"
  } > "$src/$sketch.ino"

  printf 'Compiling %s %s\n' "$library" "$version"
  arduino-cli compile --fqbn arduino:avr:uno --warnings default \
    --output-dir "$scratch/out/$sketch" "$src"
  test -s "$scratch/out/$sketch/$sketch.ino.hex"
done < /usr/local/share/arduino-avr/libraries.txt
