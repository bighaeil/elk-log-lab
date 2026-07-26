FROM node:20-alpine

# alpine 에는 타임존 DB가 없어서 TZ 환경변수가 무시됩니다.
# access.log 의 +0900 표기를 위해 설치.
RUN apk add --no-cache tzdata

WORKDIR /app

# 외부 의존성이 없습니다 (Node 내장 http 모듈만 사용).
# npm install 이 없으니 빌드가 빠르고 네트워크 이슈로 실패할 일도 없습니다.
COPY package.json ./
COPY src ./src

EXPOSE 3000

CMD ["node", "src/index.js"]
