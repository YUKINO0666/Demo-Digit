# BLE TAG Position Dashboard

Real-time BLE trilateration dashboard — แสดงตำแหน่ง Tag จาก 3 Station ผ่าน Gateway  
**Deploy:** GitHub Pages (static HTML/CSS/JS ไม่ต้องใช้ server)

---

## 📁 ไฟล์ในโปรเจกต์

```
tag-position-dashboard/
├── index.html      ← หน้าเว็บหลัก
├── style.css       ← สไตล์ทั้งหมด
├── dashboard.js    ← Logic: trilateration, simulation, WebSocket, map
└── README.md
```

---

## 🚀 Deploy บน GitHub Pages (ทำครั้งเดียว)

### 1. สร้าง Repository บน GitHub

```
https://github.com/new
```
- Repository name: `tag-position-dashboard`
- Public ✅
- อย่า check "Add README"

### 2. Upload ไฟล์

**วิธีง่าย (ผ่าน browser):**
1. เปิด repo → คลิก **"Add file"** → **"Upload files"**
2. ลาก `index.html`, `style.css`, `dashboard.js` ทั้ง 3 ไฟล์
3. คลิก **"Commit changes"**

**วิธี Git:**
```bash
git init
git add .
git commit -m "first commit"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/tag-position-dashboard.git
git push -u origin main
```

### 3. เปิด GitHub Pages

1. ไปที่ **Settings** → **Pages** (แถบซ้าย)
2. Source: **"Deploy from a branch"**
3. Branch: **main** / folder: **/ (root)**
4. คลิก **Save**
5. รอ ~2 นาที แล้วเปิด:

```
https://YOUR_USERNAME.github.io/tag-position-dashboard/
```

---

## 🔌 เชื่อมต่อกับ C++ Gateway จริง

### ฝั่ง Dashboard (dashboard.js)

เปิดไฟล์ `dashboard.js` แก้บรรทัดนี้:

```js
// บรรทัดที่ ~18 ใน CONFIG
wsEndpoint: 'ws://YOUR_GATEWAY_IP:8080',
```

### ฝั่ง C++ Gateway (ESP32 / Arduino)

ติดตั้ง library:
- `ArduinoJson`
- `WebSocketsServer` (by Markus Sattler)

```cpp
#include <WiFi.h>
#include <WebSocketsServer.h>
#include <ArduinoJson.h>

WebSocketsServer wsServer(8080);

// เรียกใช้ในฟังก์ชันที่รับข้อมูลจาก Station
void sendTagPacket(String stationMac, int tagId, int rssi, float distanceM) {
  StaticJsonDocument<128> doc;
  doc["mac"]  = stationMac;
  doc["id"]   = tagId;
  doc["rssi"] = rssi;
  doc["dist"] = distanceM;

  String json;
  serializeJson(doc, json);
  wsServer.broadcastTXT(json);
}

void setup() {
  WiFi.begin("SSID", "PASSWORD");
  wsServer.begin();
  wsServer.onEvent(webSocketEvent);
}

void loop() {
  wsServer.loop();
  // ... รับข้อมูลจาก Station แล้วเรียก sendTagPacket()
}
```

### Format JSON ที่ Dashboard รับ

```json
{
  "mac":  "68:25:DD:FD:2E:44",
  "id":   1,
  "rssi": -46,
  "dist": 0.74
}
```

---

## ⚙️ ปรับค่า Station Layout

ใน `dashboard.js` แก้ CONFIG ให้ตรงกับตำแหน่ง Station จริงในห้อง (หน่วย: เมตร):

```js
const CONFIG = {
  stations: [
    { id:0, name:'STATION 1', mac:'68:25:DD:FD:2E:44', x:0,  y:0  },
    { id:1, name:'STATION 2', mac:'AA:BB:CC:DD:EE:01', x:10, y:0  },
    { id:2, name:'STATION 3', mac:'FF:EE:DD:CC:BB:02', x:5,  y:8  },
  ],
  mapW: 12,   // ความกว้างห้อง (เมตร)
  mapH: 10,   // ความสูง/ลึกห้อง (เมตร)
};
```

---

## 🔢 Algorithm: Trilateration

ใช้สมการ algebraic trilateration (เหมือนที่ใช้ใน C++ backend):

```
Given: d0, d1, d2 (distances from 3 stations)
       (x1,y1), (x2,y2), (x3,y3) (station coordinates)

A = 2(x2-x1),  B = 2(y2-y1)
C = d0²-d1²-x1²+x2²-y1²+y2²
D = 2(x3-x1),  E = 2(y3-y1)
F = d0²-d2²-x1²+x3²-y1²+y3²

x = (CE-FB) / (AE-BD)
y = (AF-CD) / (AE-BD)
```

---

## 📡 Data Flow

```
BLE Tag
  │ (BLE Advertisement)
  ↓
Station 1,2,3 (C++ ESP32)
  │ RSSI → Distance calculation
  │ Serial / UART to Gateway
  ↓
Gateway (C++ ESP32/Raspberry Pi)
  │ JSON via WebSocket
  ↓
Dashboard (GitHub Pages)
  │ Trilateration
  ↓
Position (X, Y) displayed
```
