# MD Reader 0.12.0

여러 Mac에서 같은 책을 이어 읽을 수 있도록 iCloud Drive 폴더로 동기화한다.

- 설정 > 동기화에서 "iCloud Drive로 동기화 켜기"를 누르면 `iCloud Drive/MD Reader` 폴더를 쓴다. 다른 폴더를 골라도 된다.
- 최근 문서, 읽던 위치, 하이라이트, 해설 주석과 첨부 그림, 코치 카드(묶음·선호·복습·용어·그림·설정), 읽기·대화 설정을 맞춘다.
- iCloud Drive 밖에서 연 EPUB은 동기화 폴더의 `Books`에 한 번 복사되어 다른 Mac의 최근 문서에 나타난다.
- 책을 열기 직전에 다른 Mac의 위치를 받아 오고, 열어 둔 책에는 "다른 Mac에서 읽던 위치 · 이동" 배너가 뜬다.
- CloudKit이나 iCloud entitlement를 쓰지 않으므로 개발자 계정 없이 동작한다. 대화 기록, 메모리, API 키는 동기화하지 않는다.

## 로컬 배포

- 설치 위치: `/Volumes/Aquatope/Applications/MD Reader.app`. 기존 사용자 데이터는 유지된다.
- 로컬 배포 전용이며 Developer ID 서명이나 공증은 하지 않았다.
