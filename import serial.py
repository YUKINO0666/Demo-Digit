import serial
import asyncio
import websockets

# ตั้งค่าให้ตรงกับ upload_port และ monitor_port ใน platformio.ini ของ Gateway
SERIAL_PORT = 'COM3'  
BAUD_RATE = 115200

try:
    ser = serial.Serial(SERIAL_PORT, BAUD_RATE, timeout=0.1)
    print(f"เชื่อมต่อกับ Gateway ผ่าน {SERIAL_PORT} สำเร็จ")
except Exception as e:
    print(f"ไม่สามารถเชื่อมต่อกับพอร์ต {SERIAL_PORT} ได้: {e}")
    exit()

clients = set()

async def read_serial():
    while True:
        if ser.in_waiting:
            try:
                line = ser.readline().decode('utf-8').strip()
                if line.startswith("{"):  # ดักจับเฉพาะข้อมูลที่เป็น JSON
                    print(f"ส่งข้อมูลขึ้น Web: {line}")
                    if clients:
                        websockets.broadcast(clients, line)
            except Exception:
                pass
        await asyncio.sleep(0.01)

async def handler(websocket):
    clients.add(websocket)
    try:
        await websocket.wait_closed()
    finally:
        clients.remove(websocket)

async def main():
    async with websockets.serve(handler, "localhost", 8765):
        await read_serial()

if __name__ == "__main__":
    print("WebSocket Server ทำงานแล้วที่ ws://localhost:8765")
    asyncio.run(main())