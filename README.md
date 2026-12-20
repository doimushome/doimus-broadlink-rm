# doimus-broadlink-rm

Broadlink RM IR/RF blasters — learn and replay IR codes for AV and appliance control.

## Setup

1. Install plugin: `POST /api/v1/plugins/install` with `"package": "doimushome/doimus-broadlink-rm", "source": "github", "native": true`
2. Enter your Broadlink RM device IP in config.

## Config

| Field | Type | Description |
|---|---|---|
| `host` | string | Broadlink RM IP address (required) |
| `mac` | string | MAC address (optional) |
| `devices` | array | IR devices: `{ "name": "TV", "type": "switch", "onCode": "hex...", "offCode": "hex..." }` |

Supported device types: `switch`, `light`, `fan` (all use `onCode`/`offCode`) and
`air_conditioner`. An air conditioner can use `onCode`/`offCode` plus a `codes`
table of learned IR rows with `mode` (cool/heat/fan/dry/auto), `temperature`
(°C), `fan_speed` (auto/low/medium/high) and `code`; leave a field as `any`
(or empty temperature) to match multiple states. The most specific matching
row is sent whenever the AC is on and mode, temperature or fan speed changes.

```json
{
  "name": "Living AC",
  "type": "air_conditioner",
  "offCode": "26...",
  "codes": [
    { "mode": "cool", "temperature": 24, "fan_speed": "auto", "code": "26..." },
    { "mode": "heat", "temperature": "any", "fan_speed": "any", "code": "26..." }
  ]
}
```

## License

Released under the [Apache License 2.0](LICENSE.md).
Based on [homebridge-broadlink-rm](https://github.com/lprhodes/homebridge-broadlink-rm) by Lee Rhodes (Apache-2.0).
The Doimus name and logo are trademarks and are not licensed under this license.