// Android shell sidecar. All timestamps are device CLOCK_BOOTTIME seconds.
#define _GNU_SOURCE
#include <dirent.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/resource.h>
#include <time.h>
#include <unistd.h>

static const char *cpu_root = "/sys/devices/system/cpu";
static double seconds(clockid_t clock_id) {
    struct timespec t;
    clock_gettime(clock_id, &t);
    return t.tv_sec + t.tv_nsec / 1e9;
}

static void read_text(int fd, char *buf, size_t size) {
    ssize_t n = fd < 0 ? -1 : pread(fd, buf, size-1, 0);
    if (n <= 0) { strcpy(buf, "?"); return; }
    buf[n] = 0;
    buf[strcspn(buf, "\n\r")] = 0;
}

static int policy_fd(int id, const char *field) {
    char path[192];
    snprintf(path,sizeof(path),"%s/cpufreq/policy%d/%s",cpu_root,id,field);
    return open(path,O_RDONLY);
}
static int unity_tid(int pid) {
    char path[128],comm[64];
    snprintf(path,sizeof(path),"/proc/%d/task",pid);
    DIR *d=opendir(path);
    if (!d) return -1;
    struct dirent *e;
    int tid=-1;
    while ((e=readdir(d))) {
        int id=atoi(e->d_name);
        if (id<=0) continue;
        snprintf(path,sizeof(path),"/proc/%d/task/%d/comm",pid,id);
        int fd=open(path,O_RDONLY);
        read_text(fd,comm,sizeof(comm));
        if (fd>=0) close(fd);
        if (!strcmp(comm,"UnityMain")) { tid=id; break; }
    }
    closedir(d);
    return tid;
}

static int thread_status(int pid,int tid) {
    if (tid<=0) return -1;
    char path[128];
    snprintf(path,sizeof(path),"/proc/%d/task/%d/status",pid,tid);
    return open(path,O_RDONLY);
}
static void affinity(int fd,char *result,size_t capacity) {
    char status[8192];
    ssize_t len=fd<0?-1:pread(fd,status,sizeof(status)-1,0);
    strcpy(result,"?");
    if (len<=0) return;
    status[len]=0;
    const char *key="\nCpus_allowed_list:";
    const char *mask=strstr(status,key);
    if (!mask) return;
    mask+=strlen(key);
    mask+=strspn(mask," \t");
    size_t n=strcspn(mask,"\r\n");
    if (!n || n>=capacity || strspn(mask,"0123456789,-")!=n) return;
    memcpy(result,mask,n);
    result[n]=0;
}

int main(int argc,char **argv) {
    if (argc!=3) return 2; // private working directory; output, stop flag and ready marker live here
    int pid=atoi(argv[1]), limit=atoi(argv[2]);
    if (pid<=0 || limit<1 || limit>3600) return 2;
    (void)setpriority(PRIO_PROCESS,0,10);
    FILE *out=fopen("samples.tsv","w");
    if (!out) return 3;
    int online=open("/sys/devices/system/cpu/online",O_RDONLY), present=open("/sys/devices/system/cpu/present",O_RDONLY);
    char value[256], allowed[256],unity_allowed[256];
    read_text(present,value,sizeof(value));
    int unity=unity_tid(pid);
    int process_status=thread_status(pid,pid),unity_status=thread_status(pid,unity);
    fprintf(out,"device\t%s\t%d\t%d\n",value,pid,unity);
    struct { int id,cur,min,max; } pol[128];
    int count=0;
    for (int id=0;id<128;id++) {
        int related=policy_fd(id,"related_cpus");
        if (related<0) continue;
        read_text(related,value,sizeof(value)); close(related);
        int hw=policy_fd(id,"cpuinfo_max_freq");
        char ceiling[48]; read_text(hw,ceiling,sizeof(ceiling)); if(hw>=0)close(hw);
        fprintf(out,"policy\t%d\t%s\t%s\n",id,value,ceiling);
        pol[count].id=id; pol[count].cur=policy_fd(id,"scaling_cur_freq");
        pol[count].min=policy_fd(id,"scaling_min_freq"); pol[count].max=policy_fd(id,"scaling_max_freq");
        count++;
    }
    if (!count) {fclose(out);return 4;}
    const double started=seconds(CLOCK_BOOTTIME), cpu_start=seconds(CLOCK_PROCESS_CPUTIME_ID);
    do {
        double a=seconds(CLOCK_BOOTTIME);
        double wall=seconds(CLOCK_REALTIME);
        read_text(online,value,sizeof(value)); affinity(process_status,allowed,sizeof(allowed)); affinity(unity_status,unity_allowed,sizeof(unity_allowed));
        fprintf(out,"sample\t%.6f\t%s\t%s\t%s",a,value,allowed,unity_allowed);
        for (int i=0;i<count;i++) {
            char cur[48],min[48],max[48];
            read_text(pol[i].cur,cur,sizeof(cur));read_text(pol[i].min,min,sizeof(min));read_text(pol[i].max,max,sizeof(max));
            fprintf(out,"\t%s/%s/%s",cur,min,max);
        }
        fprintf(out,"\t%.6f\t%.6f\n",seconds(CLOCK_BOOTTIME),wall);
        if (a-started<0.25 && access("ready",F_OK)!=0) {
            FILE *ready=fopen("ready","w"); if (!ready) return 5; fclose(ready);
        }
        if (access("stop",F_OK)==0 || a-started>=limit) break;
        struct timespec delay={0,250000000};
        nanosleep(&delay,NULL);
    } while (1);
    fprintf(out,"end\t%.6f\t%.6f\n",seconds(CLOCK_BOOTTIME),seconds(CLOCK_PROCESS_CPUTIME_ID)-cpu_start);
    return fclose(out)==0 ? 0 : 6;
}
