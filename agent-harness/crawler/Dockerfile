FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt /app/
RUN pip install --no-cache-dir -r requirements.txt
COPY crawler.py /app/

CMD ["python3", "/app/crawler.py"]
