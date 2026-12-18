from datetime import datetime, timedelta, timezone
from zipfile import ZipFile
today = datetime.now(timezone(timedelta(hours=9))).date()
stay = today + timedelta(days=10)
with ZipFile('.local/sample.zip', 'w') as z:
    z.writestr('reservations.csv', 'reservationCode,bookedDate,checkInDate,nights,rooms,guests,revenue\n'
               f'SYNTHETIC-001,{today},{stay},1,4,8,40000\n')
    z.writestr('tl.csv', f'date,rankCode\n{stay},TL-A17\n')
