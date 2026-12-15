FROM python:3.11-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1
WORKDIR /opt/thundercat
COPY main.py ./
COPY backend/*.py ./backend/
COPY backend/prompts/ ./backend/prompts/
CMD ["python", "main.py"]
