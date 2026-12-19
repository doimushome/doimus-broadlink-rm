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
| `devices` | array | IR devices: each entry as `{ "name": "TV", "onCode": "hex...", "offCode": "hex..." }` |

## License

Released under the [Apache License 2.0](LICENSE.md).
Based on [homebridge-broadlink-rm](https://github.com/lprhodes/homebridge-broadlink-rm) by Lee Rhodes (Apache-2.0).
The Doimus name and logo are trademarks and are not licensed under this license.