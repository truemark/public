---
'autoalarm-handlers': patch
---

AutoAlarm no longer treats an EC2 instance as Linux when `DescribeInstances` fails. That deleted a Windows instance's memory and storage alarms and acknowledged the event. The SQS record now fails and is retried. An instance that EC2 still does not find after 31 seconds of retries is skipped, and its alarms are still deleted when it terminates.
